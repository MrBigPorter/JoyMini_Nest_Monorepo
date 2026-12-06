// ============================================================
// 文件: apps/api/src/common/chat/chat.service.clear-history.spec.ts
// 用途: 清空历史时仅清会话摘要，并写 MEMORY_CLEAR 审计（只在 cleared > 0）
// ============================================================

jest.mock('uuid', () => ({ v4: jest.fn(() => 'test-uuid') }));
jest.mock('mime', () => ({
  getExtension: jest.fn(() => 'bin'),
  getType: jest.fn(() => 'application/octet-stream'),
}));

import { AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { ChatService } from './chat.service';

function makeService() {
  const prisma: any = {
    conversation: {
      findUnique: jest.fn().mockResolvedValue({ lastMsgSeqId: 5 }),
    },
    chatMember: { update: jest.fn().mockResolvedValue({}) },
  };
  const aiMemory = {
    clearConversationSummaries: jest.fn().mockResolvedValue(2),
  };
  const auditLog = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new ChatService(
    prisma,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    aiMemory as any,
    undefined,
    auditLog as any,
  );
  return { service, prisma, aiMemory, auditLog };
}

describe('ChatService.clearHistory · 摘要清理审计（3.2）', () => {
  it('清掉摘要时写 MEMORY_CLEAR，记录用户与条数', async () => {
    const { service, prisma, aiMemory, auditLog } = makeService();

    const result = await service.clearHistory('u1', 'c1');

    expect(result).toEqual({ success: true });
    expect(prisma.chatMember.update).toHaveBeenCalledWith({
      where: { conversationId_userId: { conversationId: 'c1', userId: 'u1' } },
      data: { clearedSeqId: 5 },
    });
    expect(aiMemory.clearConversationSummaries).toHaveBeenCalledWith('u1', 'c1');
    expect(auditLog.record).toHaveBeenCalledWith({
      module: AUDIT_MODULE.MEMORY,
      action: AUDIT_ACTION.MEMORY_CLEAR,
      target: 'c1',
      from: 'summaries',
      to: 'cleared=2',
      reason: 'user=u1',
      actorId: 'u1',
    });
  });

  it('没有摘要被清时不写审计', async () => {
    const { service, aiMemory, auditLog } = makeService();
    aiMemory.clearConversationSummaries.mockResolvedValue(0);

    await service.clearHistory('u1', 'c1');

    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('摘要清理失败：不阻塞清历史，也不写审计', async () => {
    const { service, aiMemory, auditLog } = makeService();
    aiMemory.clearConversationSummaries.mockRejectedValue(new Error('db down'));

    const result = await service.clearHistory('u1', 'c1');

    expect(result).toEqual({ success: true });
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('会话不存在：抛 404，不清理摘要', async () => {
    const { service, prisma, aiMemory } = makeService();
    prisma.conversation.findUnique.mockResolvedValue(null);

    await expect(service.clearHistory('u1', 'c1')).rejects.toThrow(
      'Conversation not found',
    );
    expect(aiMemory.clearConversationSummaries).not.toHaveBeenCalled();
  });
});
