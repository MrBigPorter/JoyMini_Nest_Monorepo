// ============================================================
// 文件: apps/api/src/common/chat/chat.service.leave-group.spec.ts
// 用途: 最后一人退群解散会话后清理检查点；仍有成员时不动检查点
// ============================================================

jest.mock('uuid', () => ({ v4: jest.fn(() => 'test-uuid') }));
jest.mock('mime', () => ({
  getExtension: jest.fn(() => 'bin'),
  getType: jest.fn(() => 'application/octet-stream'),
}));

import { ChatService } from './chat.service';

function makeService() {
  const prisma: any = {
    chatMember: {
      delete: jest.fn().mockResolvedValue({}),
      count: jest.fn(),
    },
    conversation: {
      delete: jest.fn(),
    },
  };
  const avatarQueue = { add: jest.fn().mockResolvedValue({}) };
  const maintenance = { cleanupThreads: jest.fn() };
  const service = new ChatService(
    prisma,
    {} as any,
    {} as any,
    {} as any,
    avatarQueue as any,
    {} as any,
    {} as any,
    undefined,
    undefined,
    maintenance as any,
  );
  return { service, prisma, avatarQueue, maintenance };
}

describe('ChatService.leaveGroup · 检查点清理', () => {
  it('最后一人退群时删除会话并清理对应 thread', async () => {
    const { service, prisma, maintenance } = makeService();
    prisma.chatMember.count.mockResolvedValue(0);
    prisma.conversation.delete.mockResolvedValue({ threadId: 'thread_g1' });
    maintenance.cleanupThreads.mockResolvedValue({ deleted: 1, failed: 0 });

    const result = await service.leaveGroup('u1', 'g1');

    expect(result).toEqual({ success: true });
    expect(prisma.conversation.delete).toHaveBeenCalledWith({
      where: { id: 'g1' },
      select: { threadId: true },
    });
    expect(maintenance.cleanupThreads).toHaveBeenCalledWith(
      ['thread_g1'],
      'leave',
    );
  });

  it('仍有成员时不清理检查点，只触发头像更新', async () => {
    const { service, prisma, avatarQueue, maintenance } = makeService();
    prisma.chatMember.count.mockResolvedValue(1);

    await service.leaveGroup('u1', 'g1');

    expect(prisma.conversation.delete).not.toHaveBeenCalled();
    expect(maintenance.cleanupThreads).not.toHaveBeenCalled();
    expect(avatarQueue.add).toHaveBeenCalledWith(
      'update_chat_group',
      { conversationId: 'g1' },
      expect.any(Object),
    );
  });

  it('清理抛错时退群仍返回成功', async () => {
    const { service, prisma, maintenance } = makeService();
    prisma.chatMember.count.mockResolvedValue(0);
    prisma.conversation.delete.mockResolvedValue({ threadId: 'thread_g1' });
    maintenance.cleanupThreads.mockRejectedValue(
      new Error('checkpointer down'),
    );

    await expect(service.leaveGroup('u1', 'g1')).resolves.toEqual({
      success: true,
    });
  });
});
