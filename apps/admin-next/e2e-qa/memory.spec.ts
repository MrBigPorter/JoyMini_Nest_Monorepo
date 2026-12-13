/**
 * AI 客户记忆 QA — 真管理端 + 真 API（QA 栈）。
 *
 * 覆盖：
 *   - SUPER_ADMIN：分组、版本/重要度、摘要三态、覆盖率滞后、变更历史抽屉、
 *     单条删除→恢复→整用户删除（UI + API 双断言）。
 *   - ADMIN：可读，但不出现任何删除入口。
 *   - VIEWER：页面无权限 + 直连 API 403。
 *   - 手机号搜索与脱敏。
 *   - 接口 500 → 错误 banner + 重试恢复。
 *
 * 数据由 `qa/seed/memory.ts` 在每个用例前重建（前缀 `qa_mem_`），afterAll 清理。
 * 「DB 双断言」通过管理端读接口回读持久化状态，避免依赖 QA 库端口。
 */
import { execSync } from 'node:child_process';
import * as path from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect, waitForRole, tokenForRole, QA_ENV } from './fixtures';

const API_BASE = (
  process.env.QA_API_URL ??
  QA_ENV.QA_API_URL ??
  'http://127.0.0.1:4102/api'
).replace(/\/$/, '');
const REPO_ROOT = path.resolve(__dirname, '../../..');
const USER = 'qa_mem_ui_user';
const PHONE = '18800001111';

function runSeed(clean = false) {
  if (!QA_ENV.DATABASE_URL) {
    throw new Error('qa/.env.qa 缺少 DATABASE_URL（值不打印）');
  }
  execSync(`npx tsx qa/seed/memory.ts${clean ? ' --clean' : ''}`, {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: QA_ENV.DATABASE_URL },
    stdio: 'pipe',
    timeout: 120_000,
  });
}

test.beforeEach(() => {
  runSeed();
});

test.afterAll(() => {
  runSeed(true);
});

async function readUserMemory(request: APIRequestContext) {
  const res = await request.get(
    `${API_BASE}/v1/admin/ai-memory/users/${USER}`,
    { headers: { Authorization: `Bearer ${tokenForRole('SUPER_ADMIN')}` } },
  );
  expect(res.ok()).toBeTruthy();
  return (await res.json()).data as {
    memories: { key: string; status: string }[];
    summaries: { status: string; coverageLag: number | null }[];
  };
}

async function openMemory(page: Page, role: 'ADMIN' | 'SUPER_ADMIN') {
  await page.goto('/ai-ops/memory');
  await expect(page.getByRole('heading', { name: '客户记忆' })).toBeVisible({
    timeout: 180_000,
  });
  await waitForRole(page, role);
  await page.getByPlaceholder('userId（高级）').fill(USER);
  await page.getByRole('button', { name: '查看记忆' }).click();
  await expect(page.getByTitle('所在城市（city）')).toBeVisible({
    timeout: 60_000,
  });
}

/** 自动接受所有对话框；prompt 按队列作答。 */
function autoAcceptDialogs(page: Page, prompts: string[] = []) {
  const queue = [...prompts];
  page.on('dialog', async (dialog) => {
    if (dialog.type() === 'prompt') {
      await dialog.accept(queue.shift() ?? '');
      return;
    }
    await dialog.accept();
  });
}

function memoryArticle(page: Page, key: string) {
  return page
    .getByTitle(new RegExp(`（${key}）`))
    .locator('xpath=ancestor::article');
}

test.describe('SUPER_ADMIN — 记忆与摘要', () => {
  test.use({ role: 'SUPER_ADMIN' });

  test('分组、版本、重要度、摘要三态与覆盖率滞后', async ({ page }) => {
    await openMemory(page, 'SUPER_ADMIN');

    // 分组：偏好（language/addressAs）、业务事实（city/nickname）。
    await expect(page.getByRole('heading', { name: /偏好/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /业务事实/ })).toBeVisible();

    const city = memoryArticle(page, 'city');
    await expect(city.getByText('版本 v3')).toBeVisible();
    await expect(city.getByText('重要度 70%')).toBeVisible();

    // 摘要三态。
    await expect(page.getByText('生成失败')).toBeVisible();
    await expect(page.getByText(/摘要模型超时/)).toBeVisible();
    await expect(page.getByText('已清理')).toBeVisible();
    await expect(page.getByText(/滞后 4 条/)).toBeVisible();
    // 软删除记忆展示恢复入口。
    await expect(
      memoryArticle(page, 'nickname').getByRole('button', {
        name: '恢复',
      }),
    ).toBeVisible();
  });

  test('变更历史抽屉展示 UPDATE / ADD / NO-OP', async ({ page }) => {
    await openMemory(page, 'SUPER_ADMIN');

    await memoryArticle(page, 'city')
      .getByRole('button', { name: '变更历史' })
      .click();

    const drawer = page.getByRole('dialog', { name: '记忆变更历史' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText('更新')).toBeVisible();
    await expect(drawer.getByText('新增')).toBeVisible();
    await expect(drawer.getByText('未变更')).toBeVisible();
    await expect(drawer.getByText('北京')).toBeVisible();
    await expect(drawer.getByText('上海')).toBeVisible();
  });

  test('单条删除 → 恢复，UI 与接口一致', async ({ page, request }) => {
    await openMemory(page, 'SUPER_ADMIN');
    autoAcceptDialogs(page);

    // 删除 city → 软删除。
    await memoryArticle(page, 'city')
      .getByRole('button', { name: '删除' })
      .click();
    await expect(
      memoryArticle(page, 'city').getByText('已软删除'),
    ).toBeVisible();
    let state = await readUserMemory(request);
    expect(state.memories.find((m) => m.key === 'city')?.status).toBe(
      'DELETED',
    );

    // 恢复 city → ACTIVE。
    await memoryArticle(page, 'city')
      .getByRole('button', { name: '恢复' })
      .click();
    await expect(memoryArticle(page, 'city').getByText('生效中')).toBeVisible();
    state = await readUserMemory(request);
    expect(state.memories.find((m) => m.key === 'city')?.status).toBe('ACTIVE');
  });

  test('整用户删除：原因 + DELETE 两次确认后清空', async ({
    page,
    request,
  }) => {
    await openMemory(page, 'SUPER_ADMIN');
    autoAcceptDialogs(page, ['Playwright 清理', 'DELETE']);

    await page.getByRole('button', { name: '删除全部记忆' }).click();

    await expect(page.getByText('该用户暂无长期记忆')).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText('尚未生成')).toBeVisible();

    const state = await readUserMemory(request);
    expect(state.memories).toHaveLength(0);
    expect(state.summaries).toHaveLength(0);
  });

  test('手机号搜索展示脱敏结果', async ({ page }) => {
    await page.goto('/ai-ops/memory');
    await expect(page.getByRole('heading', { name: '客户记忆' })).toBeVisible({
      timeout: 180_000,
    });
    await waitForRole(page, 'SUPER_ADMIN');

    await page.getByPlaceholder('手机号').fill(PHONE);
    await page.getByRole('button', { name: '搜索用户' }).click();

    await expect(page.getByText('QA Memory User')).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText('188****1111')).toBeVisible();
    // 原始手机号不得出现在页面上。
    await expect(page.getByText(PHONE)).toHaveCount(0);
  });

  test('接口 500 展示错误 banner，重试后恢复', async ({ page }) => {
    let failed = false;
    await page.route(`**/v1/admin/ai-memory/users/${USER}`, async (route) => {
      if (!failed) {
        failed = true;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'QA 模拟读取失败' }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto('/ai-ops/memory');
    await expect(page.getByRole('heading', { name: '客户记忆' })).toBeVisible({
      timeout: 180_000,
    });
    await waitForRole(page, 'SUPER_ADMIN');
    await page.getByPlaceholder('userId（高级）').fill(USER);
    await page.getByRole('button', { name: '查看记忆' }).click();

    await expect(page.getByText(/QA 模拟读取失败/)).toBeVisible({
      timeout: 60_000,
    });

    await page.getByRole('button', { name: '重试' }).click();
    await expect(page.getByTitle('所在城市（city）')).toBeVisible({
      timeout: 60_000,
    });
  });
});

test.describe('ADMIN — 只读', () => {
  test.use({ role: 'ADMIN' });

  test('可查看记忆但不出现删除入口', async ({ page }) => {
    await openMemory(page, 'ADMIN');

    await expect(page.getByTitle('所在城市（city）')).toBeVisible();
    await expect(page.getByRole('button', { name: '删除' })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: '删除全部记忆' }),
    ).toHaveCount(0);
    await expect(page.getByText('危险操作')).toHaveCount(0);
  });
});

test.describe('VIEWER — 无权限', () => {
  test.use({ role: 'VIEWER' });

  test('页面提示无权限，直连接口 403', async ({ page, request }) => {
    await page.goto('/ai-ops/memory');
    await expect(page.getByText(/无权查看客户记忆/)).toBeVisible({
      timeout: 180_000,
    });
    await waitForRole(page, 'VIEWER');

    const res = await request.get(
      `${API_BASE}/v1/admin/ai-memory/users/${USER}`,
      { headers: { Authorization: `Bearer ${tokenForRole('VIEWER')}` } },
    );
    expect(res.status()).toBe(403);
  });
});
