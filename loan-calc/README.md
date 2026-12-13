# loan-calc

精确的贷款计算库：等额本息还款计划、有效利率（IRR）、提前还款与费用，全部基于任意精度十进制运算。

纯 JavaScript、零依赖、ESM，Node >= 18。

## 为什么不用普通浮点数

```js
0.1 + 0.2            // 0.30000000000000004
(1.005).toFixed(2)   // "1.00"（应为 "1.01"）
```

金额计算里这些误差会滚成对不上账的分。本库用 `BigInt` 以 10^18 为标度存储所有数值，只在输出时按「四舍五入、远离零」保留 2 位小数。

```js
import { Decimal } from 'loan-calc';

Decimal.from('0.1').add('0.2').toString(); // '0.3'
Decimal.from('1.005').format(2);           // '1.01'
```

## 快速开始

```js
import { calculate, earlyPayoff } from './src/index.js';

const loan = {
  principal: 100000,       // 本金
  annualRate: 0.045,       // 年利率 4.5%
  termMonths: 360,         // 360 期（月）
  startDate: '2026-01-31', // 放款日（可选，默认今天 UTC）
  fees: {
    origination: 2000,            // 放款时一次性扣除的费用
    monthly: 5,                   // 每期附加服务费
    penaltyRate: 0.01,            // 提前还款罚金 = 剩余本金 × 1%
    penaltyMonthsOfInterest: 0,   // 或：罚几个月利息（可与 rate 叠加）
  },
};

const result = calculate(loan);
result.payment;            // '506.69'
result.totals;             // { payments, interest, principal }
result.effectiveRate;      // { monthly, nominalAnnual, effectiveAnnual }
result.schedule[0];
// { period: 1, date: '2026-02-28', payment: '506.69',
//   interest: '375.00', principal: '131.69', balance: '99868.31' }

earlyPayoff(loan, 60);
// { paidPeriods: 60, remainingPrincipal: '91157.57', penalty: '911.58',
//   payoffAmount: '92069.15', futureInterestSaved: '60845.60' }
```

## API

### `calculate(input)`

返回完整还款计划、合计与有效利率。所有金额字段是保留 2 位小数的字符串，利率是十进制字符串。

| 字段 | 类型 | 说明 |
|---|---|---|
| `principal` | `number \| string` | 本金，> 0 |
| `annualRate` | `number \| string` | 年利率，小数形式（`0.045` 表示 4.5%），0 ≤ r ≤ 5 |
| `termMonths` | `integer` | 期数（月），1–600 |
| `startDate` | `Date \| 'YYYY-MM-DD'` | 放款日；默认今天（UTC） |
| `fees.origination` | `number \| string` | 放款时扣除的费用，须小于本金 |
| `fees.monthly` | `number \| string` | 每期附加费 |
| `fees.penaltyRate` | `number \| string` | 提前还款罚金比例（剩余本金 × rate），0–1 |
| `fees.penaltyMonthsOfInterest` | `integer` | 提前还款罚金 = 剩余本金 × 月利率 × 月数，0–36 |

返回：

```js
{
  principal: '100000.00',
  annualRate: '0.045',
  termMonths: 360,
  startDate: '2026-01-31',
  payment: '506.69',
  monthlyRate: '0.00375',
  schedule: [{ period, date, payment, interest, principal, balance }],
  totals: { payments: '182404.57', interest: '82404.57', principal: '100000.00' },
  effectiveRate: {
    monthly: '0.0037499950...',      // 月有效利率
    nominalAnnual: '0.0449999405...', // 月利率 × 12
    effectiveAnnual: '0.0459397630...'// (1 + 月利率)^12 - 1
  }
}
```

### `earlyPayoff(input, paidPeriods)`

已还 `paidPeriods` 期后一次性结清。`paidPeriods` 取 0 到 `termMonths - 1`。

返回 `remainingPrincipal`（剩余本金）、`penalty`（罚金）、`payoffAmount`（结清总额）、`futureInterestSaved`（省下的未来利息）。

### `buildSchedule(input)`

与 `calculate` 相同口径，但返回内部 `Decimal` 对象，方便继续做精确运算（例如自定义报表），不经过字符串序列化。

### `Decimal`

任意精度十进制数值类，缩放 10^18：

```js
Decimal.from(value)   // number | string | bigint | Decimal
.add / .sub / .mul / .div   // div 按 18 位小数四舍五入
.pow(整数指数)
.cmp / .eq / .lt / .lte / .gt / .gte
.round(位数)  .format(位数)  .toString()  .toNumber()
```

支持科学计数法输入（`'1e-7'`、`1.5e3`），`number` 输入会按其最短十进制表示解析。

## 计算口径

- **还款方式**：等额本息（annuity）。月利率 = 年利率 ÷ 12；`payment = P·i / (1 − (1+i)^−n)`，四舍五入到分。
- **逐期利息**：`余额 × 月利率`，四舍五入到分；本金部分 = 当期还款 − 利息（精确差）。
- **末期调整**：最后一期本金 = 剩余余额，还款额 = 本金 + 利息，保证余额归零；因此末期金额可能与常规期不同。
- **日期**：全部按 UTC；每期日期 = 放款日 + N 个月，月末钳制（1 月 31 日 → 2 月 28/29 日，下一期回到 31 日）。
- **有效利率**：对真实现金流解 IRR（二分法，精度 1e-15）。`t=0` 现金流为 `本金 − origination`，每期现金流为 `还款 + monthly`。无费用时与年利率一致（受逐期取整影响，误差约 1e-8）。
- **提前还款**：`罚金 = 剩余本金 × penaltyRate + 剩余本金 × 月利率 × penaltyMonthsOfInterest`，四舍五入到分。
- **舍入**：一律「四舍五入、远离零」（2.5 → 3，−2.5 → −3），不做银行家舍入。

## 错误码

| code | 含义 |
|---|---|
| `E_INVALID_INPUT` | 数值非法（负本金、利率越界、非数字等） |
| `E_INVALID_TERM` | 期数不是 1–600 的整数 |
| `E_INVALID_DATE` | 日期格式错误或不是真实日历日期 |
| `E_INVALID_FEES` | 费用参数越界（origination ≥ 本金、罚金比例 > 1 等） |
| `E_INVALID_PERIOD` | `paidPeriods` 越界 |
| `E_NON_AMORTIZING` | 还款额不足以覆盖利息，贷款永还不完 |
| `E_IRR_UNSOLVABLE` | 现金流无法定位有效利率（理论上不会出现在合法输入上） |

所有错误都是 `FinanceError`，可用 `err.code` 分支处理。

## 限制

- 只实现等额本息；等额本金、按日计息、实际/360 天数规则未实现。
- 有效利率假设持有到期（不建模提前还款后的现金流）。
- 不包含税费、保险、利率浮动（ARM）。
- 计算是纯函数，不涉及数据库、时间区或网络。

## 测试

```bash
npm test
```

27 个用例覆盖：十进制精度与舍入、还款计划不变量（本金合计、末期归零）、月末日期钳制、有效利率（含费用）、提前还款、全部错误码。

## License

MIT
