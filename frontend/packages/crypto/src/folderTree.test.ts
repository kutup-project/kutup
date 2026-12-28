// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('./rustWasm', async () => {
  const [{ readFile }, module] = await Promise.all([
    import('node:fs/promises'),
    import('../../../wasm/crypto-wasm/kutup_crypto_wasm.js'),
  ])
  const wasm = await readFile(new URL(
    '../../../wasm/crypto-wasm/kutup_crypto_wasm_bg.wasm',
    import.meta.url,
  ))
  await module.default({ module_or_path: wasm })
  return { getCryptoWasm: async () => module }
})


import vector from '../../../../crates/kutup-crypto/tests/vectors/drive-parent-key-v1.json'
import { fromBase64 } from './base64'
import { openFolderKeyFromParentV1, sealFolderKeyForParentV1 } from './folderTree'

const at = { folderId: vector.folderId, parentFolderId: vector.parentFolderId, folderEpoch: vector.folderEpoch, parentEpoch: vector.parentEpoch }
const folderKey = fromBase64(vector.folderKey)
const parentKey = fromBase64(vector.parentKey)

describe("a folder's key under its parent's", () => {
  it('opens the fixed vector, and what it seals', async () => {
    expect(await openFolderKeyFromParentV1(vector.envelope, parentKey, at)).toEqual(folderKey)
    expect(await openFolderKeyFromParentV1(await sealFolderKeyForParentV1(folderKey, parentKey, at), parentKey, at)).toEqual(folderKey)
  })

  it('opens for no other folder, parent, epoch or key', async () => {
    const other = '33333333-3333-4333-8333-333333333333'
    for (const wrong of [{ folderId: other }, { parentFolderId: other }, { folderEpoch: 1 }, { parentEpoch: 4 }]) {
      await expect(openFolderKeyFromParentV1(vector.envelope, parentKey, { ...at, ...wrong })).rejects.toThrow()
    }
    await expect(openFolderKeyFromParentV1(vector.envelope, folderKey, at)).rejects.toThrow()
    await expect(sealFolderKeyForParentV1(folderKey, parentKey, { ...at, parentFolderId: at.folderId })).rejects.toThrow('its own parent')
  })
})
