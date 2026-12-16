/* eslint-disable @typescript-eslint/unbound-method -- 测试里把原型方法当值传给 Reflect.getMetadata */
import { AUDIT_ACTION, AUDIT_MODULE, Role } from '@lucky/shared';
import { AUDIT_METADATA_KEY } from '@api/common/audit/audit.decorator';
import { ROLES_KEY } from '../auth/roles.decorator';
import { EvalConfigController } from './eval-config.controller';

function makeController() {
  const evaluator = {
    list: jest.fn(),
    create: jest.fn(async (dto: any) => ({
      id: 'ev-1',
      key: dto.key,
      source: 'CUSTOM',
      activeVersion: { id: 'evv-1', version: 1 },
    })),
    createVersion: jest.fn(),
    activate: jest.fn(),
    deactivate: jest.fn(),
    softDeleteVersion: jest.fn(),
    restoreVersion: jest.fn(),
    listVersions: jest.fn(),
  };
  const rule = {
    list: jest.fn(),
    appendVersion: jest.fn(),
    assign: jest.fn(),
    disableAssignment: jest.fn(),
  };
  const score = { listByRun: jest.fn(), write: jest.fn() };
  const datasetVersion = {
    listVersions: jest.fn(),
    getActiveVersion: jest.fn(),
    publish: jest.fn(),
    activate: jest.fn(),
    readPinnedCases: jest.fn(),
    readVersionChanges: jest.fn(),
  };
  const variableMapping = {
    list: jest.fn(),
    listVersions: jest.fn(),
    create: jest.fn(),
    createVersion: jest.fn(),
    activate: jest.fn(),
  };
  const seed = {
    seedBuiltinEvaluators: jest.fn(),
    seedBuiltinVariableMapping: jest.fn(),
  };
  const controller = new EvalConfigController(
    evaluator as any,
    rule as any,
    score as any,
    datasetVersion as any,
    variableMapping as any,
    seed as any,
  );
  return {
    controller,
    evaluator,
    rule,
    score,
    datasetVersion,
    variableMapping,
    seed,
  };
}

describe('EvalConfigController', () => {
  it('写接口仅 ADMIN/SUPER_ADMIN，读接口允许 VIEWER', () => {
    const { controller } = makeController();
    const proto = Object.getPrototypeOf(controller) as Record<string, any>;

    for (const method of [
      proto.createEvaluator,
      proto.createVersion,
      proto.activateVersion,
      proto.deactivate,
      proto.deleteVersion,
      proto.restoreVersion,
      proto.appendRuleVersion,
      proto.assignEvaluator,
      proto.disableAssignment,
      proto.writeScore,
      proto.repairSeed,
      proto.publishDatasetVersion,
      proto.activateDatasetVersion,
      proto.createVariableMapping,
      proto.createVariableMappingVersion,
      proto.activateVariableMappingVersion,
    ]) {
      const roles = Reflect.getMetadata(ROLES_KEY, method) as Role[];
      expect(roles).toEqual([Role.SUPER_ADMIN, Role.ADMIN]);
      expect(roles).not.toContain(Role.VIEWER);
    }

    for (const method of [
      proto.listEvaluators,
      proto.listVersions,
      proto.listRules,
      proto.listScores,
      proto.listDatasetVersions,
      proto.getActiveDatasetVersion,
      proto.readPinnedCases,
      proto.readVersionChanges,
      proto.listVariableMappings,
      proto.listVariableMappingVersions,
    ]) {
      const roles = Reflect.getMetadata(ROLES_KEY, method) as Role[];
      expect(roles).toContain(Role.VIEWER);
    }
  });

  it('写接口带审计元数据', () => {
    const { controller } = makeController();
    const proto = Object.getPrototypeOf(controller) as Record<string, any>;

    const audit = Reflect.getMetadata(AUDIT_METADATA_KEY, proto.writeScore) as {
      module: string;
      action: string;
    };
    expect(audit).toEqual({
      module: AUDIT_MODULE.EVAL,
      action: AUDIT_ACTION.EVAL_SCORE_WRITE,
      targetParam: 'runId',
    });
    expect(
      Reflect.getMetadata(AUDIT_METADATA_KEY, proto.createEvaluator),
    ).toBeTruthy();
    expect(
      Reflect.getMetadata(AUDIT_METADATA_KEY, proto.repairSeed),
    ).toBeTruthy();
  });

  it('发布接口要求并透传原因，审计记录 reason', async () => {
    const { controller, datasetVersion } = makeController();
    const proto = Object.getPrototypeOf(controller) as Record<string, any>;
    const audit = Reflect.getMetadata(
      AUDIT_METADATA_KEY,
      proto.publishDatasetVersion,
    ) as { targetParam?: string; reasonParam?: string };
    expect(audit).toMatchObject({
      targetParam: 'datasetId',
      reasonParam: 'reason',
    });

    datasetVersion.publish.mockResolvedValue({
      version: { id: 'dsv-1', version: 1 },
      created: true,
    });
    await controller.publishDatasetVersion(
      'ds-1',
      { reason: '补充退款题' },
      'admin-1',
    );

    expect(datasetVersion.publish).toHaveBeenCalledWith(
      'ds-1',
      'admin-1',
      '补充退款题',
    );
  });

  it('激活版本接口透传原因字段给审计，未填原因也接受', async () => {
    const { controller, datasetVersion } = makeController();
    const proto = Object.getPrototypeOf(controller) as Record<string, any>;
    const audit = Reflect.getMetadata(
      AUDIT_METADATA_KEY,
      proto.activateDatasetVersion,
    ) as { targetParam?: string; reasonParam?: string };
    expect(audit).toMatchObject({
      targetParam: 'versionId',
      reasonParam: 'reason',
    });

    datasetVersion.activate.mockResolvedValue({ id: 'ds-1' });
    await controller.activateDatasetVersion('ds-1', 'dsv-1', {
      reason: '回滚到稳定版',
    });
    await controller.activateDatasetVersion('ds-1', 'dsv-1', {});

    expect(datasetVersion.activate).toHaveBeenNthCalledWith(1, 'ds-1', 'dsv-1');
    expect(datasetVersion.activate).toHaveBeenNthCalledWith(2, 'ds-1', 'dsv-1');
  });

  it('读取版本变更明细接口校验数据集与版本并透传', async () => {
    const { controller, datasetVersion } = makeController();
    datasetVersion.readVersionChanges.mockResolvedValue({
      versionId: 'dsv-1',
      version: 1,
      baseVersion: null,
      isFirstVersion: true,
      added: [],
      modified: [],
      removed: [],
      unchanged: 0,
      summary: { total: 0, added: 0, modified: 0, removed: 0, unchanged: 0 },
    });

    const result = await controller.readVersionChanges('ds-1', 'dsv-1');

    expect(datasetVersion.readVersionChanges).toHaveBeenCalledWith(
      'ds-1',
      'dsv-1',
    );
    expect(result).toMatchObject({ versionId: 'dsv-1', isFirstVersion: true });
  });

  it('新建判官返回含版本号与来源', async () => {
    const { controller, evaluator } = makeController();

    const result = await controller.createEvaluator(
      {
        key: 'custom-judge',
        name: 'Custom',
        promptTemplate: 'p',
        model: 'm',
        vendor: 'v',
      },
      'admin-1',
    );

    expect(evaluator.create).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'custom-judge' }),
      'admin-1',
    );
    expect(result).toMatchObject({
      source: 'CUSTOM',
      activeVersion: { version: 1 },
    });
  });

  it('修复入口显式激活内置判官', async () => {
    const { controller, seed } = makeController();
    seed.seedBuiltinEvaluators.mockResolvedValue({ evaluators: 2 });
    seed.seedBuiltinVariableMapping.mockResolvedValue({ created: false });

    await controller.repairSeed();

    expect(seed.seedBuiltinEvaluators).toHaveBeenCalledWith({
      activate: true,
    });
    expect(seed.seedBuiltinVariableMapping).toHaveBeenCalledWith({
      activate: true,
    });
  });
});
