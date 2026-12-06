import { FlowVersioningController } from './flow-versioning.controller';
import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { AuditLogService } from '@api/common/audit/audit-log.service';

function makeController() {
  const flowVersioning = {
    registerDefinition: jest.fn(),
    bindLatest: jest.fn(),
    switchDefinition: jest.fn(),
    rollbackState: jest.fn(),
  };
  const auditLog = { record: jest.fn().mockResolvedValue(undefined) };
  const controller = new FlowVersioningController(
    flowVersioning as any,
    auditLog as any,
  );
  return { controller, flowVersioning, auditLog };
}

describe('FlowVersioningController 审计（ai-ops-audit-coverage 5.3）', () => {
  it('绑定写一条审计，含目标会话与目标流程', async () => {
    const { controller, flowVersioning, auditLog } = makeController();
    flowVersioning.bindLatest.mockResolvedValue({ ok: true });

    await controller.bind(
      { conversationId: 'conv-1', flowType: 'refund' } as any,
      'admin-1',
    );

    expect(auditLog.record).toHaveBeenCalledWith({
      module: AUDIT_MODULE.FLOWS,
      action: AUDIT_ACTION.FLOW_BIND,
      target: 'conv-1',
      from: 'unbound',
      to: 'flow=refund',
      actorId: 'admin-1',
    });
  });

  it('切换失败（ok=false）不写审计', async () => {
    const { controller, flowVersioning, auditLog } = makeController();
    flowVersioning.switchDefinition.mockResolvedValue({ ok: false });

    await controller.switch(
      { conversationId: 'conv-1', toVersionId: 'v2' } as any,
      'admin-1',
    );

    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('审计写入失败不影响切换结果（fail-open）', async () => {
    const flowVersioning = {
      switchDefinition: jest.fn().mockResolvedValue({ ok: true }),
    };
    const prisma: any = {
      adminOperationLog: {
        create: jest.fn().mockRejectedValue(new Error('db down')),
      },
      adminUser: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const controller = new FlowVersioningController(
      flowVersioning as any,
      new AuditLogService(prisma),
    );

    await expect(
      controller.switch(
        { conversationId: 'conv-1', toVersionId: 'v2' } as any,
        'admin-1',
      ),
    ).resolves.toEqual({ ok: true });
    expect(flowVersioning.switchDefinition).toHaveBeenCalledTimes(1);
  });
});
