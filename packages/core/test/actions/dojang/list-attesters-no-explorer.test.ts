import { describe, it, expect, vi } from 'vitest';

import { GIWAErrorCode, listDojangAttesters } from '@giwa-io/core';
import { createMockReadClient } from '../../helpers/mock-transport';

// Attesters are listed from explorer logs; a chain with a Dojang deployment but no
// explorer configured cannot list them. Isolated in its own file because the
// module mock applies to the whole file.
vi.mock('../../../src/resources/explorer', () => ({
  getExplorerApiUrl: () => undefined,
}));

describe('listDojangAttesters without an explorer', () => {
  it('fails with DOJANG_QUERY_FAILED and says why', async () => {
    await expect(listDojangAttesters(createMockReadClient())).rejects.toMatchObject({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: expect.stringContaining('No explorer configured'),
    });
  });
});
