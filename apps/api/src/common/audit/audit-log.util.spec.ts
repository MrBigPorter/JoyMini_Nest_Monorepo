import { parseAuditDetails, serializeAuditDetails } from './audit-log.util';

describe('audit-log.util', () => {
  it('serializes and parses details round-trip', () => {
    const raw = serializeAuditDetails({
      target: 'cluster-1',
      from: 'NEW',
      to: 'FIXING',
      reason: null,
      actorId: 'admin-1',
    });

    expect(JSON.parse(raw)).toEqual({
      target: 'cluster-1',
      from: 'NEW',
      to: 'FIXING',
      reason: null,
      actorId: 'admin-1',
    });
    expect(parseAuditDetails(raw)).toEqual({
      details: {
        target: 'cluster-1',
        from: 'NEW',
        to: 'FIXING',
        reason: null,
        actorId: 'admin-1',
      },
      raw,
    });
  });

  it('drops undefined fields but keeps null', () => {
    const raw = serializeAuditDetails({
      target: 'alert-1',
      from: undefined,
      to: null,
    });
    expect(JSON.parse(raw)).toEqual({ target: 'alert-1', to: null });
  });

  it('keeps raw text when details is not valid JSON', () => {
    expect(parseAuditDetails('not-json')).toEqual({
      details: null,
      raw: 'not-json',
    });
  });

  it('keeps raw text when details is not an object', () => {
    expect(parseAuditDetails('["a"]')).toEqual({
      details: null,
      raw: '["a"]',
    });
  });

  it('returns null for empty details', () => {
    expect(parseAuditDetails(null)).toBeNull();
    expect(parseAuditDetails('')).toBeNull();
  });
});
