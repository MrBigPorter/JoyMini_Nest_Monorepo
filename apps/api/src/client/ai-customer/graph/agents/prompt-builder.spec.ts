import { buildAgentPrompt, type AgentPromptConfig } from './prompt-builder';

describe('buildAgentPrompt', () => {
  const minimalConfig: AgentPromptConfig = {
    role: 'You are the test assistant. Respond in English.',
    domainName: 'test',
    userId: 'user_123',
    workflow: 'Step 1: Understand the request\nStep 2: Respond',
    examples: 'User: "Hello"\n→ Reply: "Hi there!"',
    scopeRestriction: {
      domain: 'test',
      handles: ['testing', 'demo'],
      outside: ['production', 'live'],
    },
  };

  it('includes the role section', () => {
    const prompt = buildAgentPrompt(minimalConfig);
    expect(prompt).toContain(minimalConfig.role);
  });

  it('includes Current User section with userId', () => {
    const prompt = buildAgentPrompt(minimalConfig);
    expect(prompt).toContain('## Current User');
    expect(prompt).toContain('user_123');
    expect(prompt).toContain('Do NOT ask the user for their userId');
  });

  it('includes Workflow section', () => {
    const prompt = buildAgentPrompt(minimalConfig);
    expect(prompt).toContain('## Your Workflow');
    expect(prompt).toContain('Step 1: Understand the request');
  });

  it('includes Hard Rules with Scope Restriction', () => {
    const prompt = buildAgentPrompt(minimalConfig);
    expect(prompt).toContain('## Hard Rules');
    expect(prompt).toContain('### CRITICAL: Scope Restriction');
    expect(prompt).toContain('You ONLY handle test');
    expect(prompt).toContain('testing');
    expect(prompt).toContain('outside your scope');
  });

  it('includes common hard rules', () => {
    const prompt = buildAgentPrompt(minimalConfig);
    expect(prompt).toContain('You MUST call at least one tool');
    expect(prompt).toContain('NEVER make up data');
    expect(prompt).toContain('pass the userId parameter');
  });

  it('common hard rules 约束数字与时限保真', () => {
    const prompt = buildAgentPrompt(minimalConfig);
    expect(prompt).toContain('Quote numbers, fees, percentages');
    expect(prompt).toContain('keep "0.8%" as "0.8%"');
    expect(prompt).toContain('Do NOT state any processing time');
    expect(prompt).toContain('no confirmed time is available');
    expect(prompt).toContain('estimated arrival time shown when submitting');
    expect(prompt).toContain('instead of only suggesting they contact support');
    expect(prompt).toContain('quote the whole expression exactly');
    expect(prompt).toContain('never restate the rate as 0%');
  });

  it('includes Example section', () => {
    const prompt = buildAgentPrompt(minimalConfig);
    expect(prompt).toContain('## Example');
    expect(prompt).toContain('"Hello"');
  });

  it('does NOT include optional sections by default', () => {
    const prompt = buildAgentPrompt(minimalConfig);
    expect(prompt).not.toContain('## Available Tools');
    expect(prompt).not.toContain('## Display Format');
    expect(prompt).not.toContain('## Current Flow Context');
    expect(prompt).not.toContain(minimalConfig.domainRules ?? '__NONEXISTENT__');
  });

  it('includes Available Tools from runtime tools, ignoring legacy availableTools snapshot', () => {
    const prompt = buildAgentPrompt({
      ...minimalConfig,
      availableTools: '1. **Legacy Snapshot Tool** - Should be ignored',
      runtimeTools: [
        { name: 'ToolA', description: 'Does X', kind: 'read' },
        { name: 'ToolB', description: 'Does Y', kind: 'read' },
      ],
    });
    expect(prompt).toContain('## Available Tools');
    expect(prompt).toContain('**ToolA** - Does X');
    expect(prompt).toContain('**ToolB** - Does Y');
    expect(prompt).not.toContain('Legacy Snapshot Tool');
  });

  it('injects the canonical write operation policy only when a write tool is bound', () => {
    const readOnly = buildAgentPrompt({
      ...minimalConfig,
      runtimeTools: [{ name: 'getThing', description: 'read', kind: 'read' }],
    });
    expect(readOnly).not.toContain('## Write Operations (System-Enforced)');

    const withWrite = buildAgentPrompt({
      ...minimalConfig,
      runtimeTools: [
        { name: 'getThing', description: 'read', kind: 'read' },
        { name: 'createThing', description: 'write', kind: 'write' },
      ],
    });
    expect(withWrite).toContain('## Write Operations (System-Enforced)');
    expect(withWrite).toContain('`createThing`');
    expect(withWrite).toContain('confirmation card');
    expect(withWrite).toContain('Do NOT ask for a separate textual confirmation');
    expect(withWrite).toContain('Do NOT ask for optional fields');
  });

  it('includes Display Format when provided', () => {
    const prompt = buildAgentPrompt({
      ...minimalConfig,
      displayFormat: '- Use ₱ for money\n- Use "coins" for in-app currency',
    });
    expect(prompt).toContain('## Display Format');
    expect(prompt).toContain('₱ for money');
  });

  it('includes Current Flow Context when flowContext=true', () => {
    const prompt = buildAgentPrompt({
      ...minimalConfig,
      flowContext: true,
    });
    expect(prompt).toContain('## Current Flow Context');
    expect(prompt).toContain('updateFlowData');
    expect(prompt).toContain('updateFlowStatus');
  });

  it('includes Domain Rules when provided', () => {
    const prompt = buildAgentPrompt({
      ...minimalConfig,
      domainRules: '## Special Rules\n- Rule A\n- Rule B',
    });
    expect(prompt).toContain('## Special Rules');
    expect(prompt).toContain('Rule A');
  });

  it('includes custom Hard Rules', () => {
    const prompt = buildAgentPrompt({
      ...minimalConfig,
      hardRules: ['- Never do X', '- Always do Y'],
    });
    expect(prompt).toContain('Never do X');
    expect(prompt).toContain('Always do Y');
  });

  it('builds scope restriction with handles and outside lists', () => {
    const prompt = buildAgentPrompt({
      ...minimalConfig,
      scopeRestriction: {
        domain: 'wallet/KYC',
        handles: ['balance', 'transactions', 'withdrawal'],
        outside: ['coupons', 'orders', 'products'],
      },
    });
    expect(prompt).toContain('balance');
    expect(prompt).toContain('transactions');
    expect(prompt).toContain('coupons');
    expect(prompt).toContain('orders');
    expect(prompt).toContain('products');
    expect(prompt).toContain('Do NOT say "this is outside my scope"');
  });

  it('sections are joined with double newlines', () => {
    const prompt = buildAgentPrompt(minimalConfig);
    // Each section should be separated by blank lines
    const sections = prompt.split('\n\n');
    expect(sections.length).toBeGreaterThanOrEqual(5); // role, current user, workflow, hard rules, example
  });
});
