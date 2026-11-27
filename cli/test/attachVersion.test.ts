import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { MAX_FILE_BYTES } from '../src/files.js'
import { ITEM_ID, runCli, tempDir, type Routes, type Sent } from './fake.js'

const level4 = { effective: 4, name: 'Act' }
const REPORT = '33333333-3333-4333-8333-333333333333'
const REPORT_COPY = '44444444-4444-4444-8444-444444444444'
const PHOTO = '55555555-5555-4555-8555-555555555555'

const LIST = `GET /items/${ITEM_ID}/attachments`
const ATTACH = `POST /items/${ITEM_ID}/attachments`

const listing = (files: { id: string; filename: string; version?: number }[]) => ({ status: 200, body: { data: { attachments: files } } })

/** The server's answer to an upload: version 2 when the request replaced a file, else 1. */
const attachedBody = (sent: Sent) => {
  const fields = typeof sent.body === 'object' && sent.body !== null ? sent.body : {}
  const filename = 'filename' in fields && typeof fields.filename === 'string' ? fields.filename : 'file'
  const replaces = 'replaces_attachment_id' in fields && typeof fields.replaces_attachment_id === 'string'
  return {
    status: 201,
    body: { data: { outcome: 'applied', level: level4, attachment: { id: `att-${filename}`, item_id: ITEM_ID, filename, mime_type: 'application/pdf', size_bytes: 5, url: 'https://files.example.test/x', version: replaces ? 2 : 1 } } },
  }
}

async function run(args: string[], routes: Routes, files: Record<string, string | Uint8Array> = { 'One board for the presale.pdf': '%PDF-' }) {
  const dir = await tempDir()
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content)
  const paths = Object.keys(files).map((name) => join(dir, name))
  return runCli(['attach', ITEM_ID, ...paths, ...args], routes)
}

test('--new-version: the file of the same name becomes its newest version, and the output says version 2', async () => {
  const result = await run(['--new-version'], {
    [LIST]: listing([{ id: PHOTO, filename: 'site.png' }, { id: REPORT, filename: 'One board for the presale.pdf' }]),
    [ATTACH]: attachedBody,
  })
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(result.sent.map((s) => `${s.method} ${s.path}`), [`GET /items/${ITEM_ID}/attachments`, `POST /items/${ITEM_ID}/attachments`])
  assert.deepEqual(result.sent[1]?.body, {
    filename: 'One board for the presale.pdf',
    mime_type: 'application/pdf',
    content_base64: Buffer.from('%PDF-').toString('base64'),
    replaces_attachment_id: REPORT,
  })
  assert.match(result.stdout, /Attached "One board for the presale\.pdf" \(5 bytes\) as version 2 to /)
})

test('--new-version with no current file of that name adds a new file and says so', async () => {
  const result = await run(['--new-version'], { [LIST]: listing([{ id: PHOTO, filename: 'site.png' }]), [ATTACH]: attachedBody })
  assert.equal(result.code, 0, result.stderr)
  const body = result.sent[1]?.body
  assert.ok(typeof body === 'object' && body !== null && !('replaces_attachment_id' in body))
  assert.match(result.stdout, /Attached "One board for the presale\.pdf"/)
  assert.doesNotMatch(result.stdout, /as version/)
  assert.match(result.stdout, /No current file named "One board for the presale\.pdf" on this item, so it was added as a new file\./)
})

test('--new-version with two current files of that name stops, sends nothing and lists them', async () => {
  const result = await run(['--new-version'], {
    [LIST]: listing([{ id: REPORT, filename: 'One board for the presale.pdf', version: 2 }, { id: REPORT_COPY, filename: 'One board for the presale.pdf' }]),
  })
  assert.equal(result.code, 2)
  assert.match(result.stderr, /2 current files on this item are named "One board for the presale\.pdf"\. Nothing was sent\./)
  assert.ok(result.stderr.includes(`${REPORT}  One board for the presale.pdf (version 2)`))
  assert.ok(result.stderr.includes(`${REPORT_COPY}  One board for the presale.pdf (version 1)`))
  assert.match(result.stderr, /--version-of <attachment id>/)
  assert.equal(result.sent.some((s) => s.method === 'POST'), false)
})

test('--version-of picks the file by its id without listing, whatever the name', async () => {
  const result = await run(['--version-of', REPORT_COPY], { [ATTACH]: attachedBody })
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(result.sent.map((s) => `${s.method} ${s.path}`), [`POST /items/${ITEM_ID}/attachments`])
  assert.equal((result.sent[0]?.body as { replaces_attachment_id: string }).replaces_attachment_id, REPORT_COPY)
  assert.match(result.stdout, /as version 2/)
})

test('--version-of: needs an attachment id and exactly one file; both flags together are refused', async () => {
  const notId = await run(['--version-of', 'the old one'], {})
  assert.equal(notId.code, 2)
  assert.match(notId.stderr, /is not an attachment id/)

  const two = await run(['--version-of', REPORT], {}, { 'a.pdf': '%PDF-', 'b.pdf': '%PDF-' })
  assert.equal(two.code, 2)
  assert.match(two.stderr, /replaces one file, so give it exactly one file/)

  const both = await run(['--new-version', '--version-of', REPORT], {})
  assert.equal(both.code, 2)
  assert.match(both.stderr, /not both/)
  assert.equal(both.sent.length + two.sent.length + notId.sent.length, 0)
})

test('--new-version with several files: each is matched by its own name; two of one name are refused', async () => {
  const many = await run(['--new-version'], {
    [LIST]: listing([{ id: REPORT, filename: 'a.pdf' }]),
    [ATTACH]: attachedBody,
  }, { 'a.pdf': '%PDF-', 'b.pdf': '%PDF-' })
  assert.equal(many.code, 0, many.stderr)
  assert.equal((many.sent[1]?.body as { replaces_attachment_id: string }).replaces_attachment_id, REPORT)
  assert.equal('replaces_attachment_id' in (many.sent[2]?.body as object), false)
  assert.match(many.stdout, /No current file named "b\.pdf"/)

  const dir = await tempDir()
  await writeFile(join(dir, 'x.pdf'), '%PDF-')
  const again = await runCli(['attach', ITEM_ID, join(dir, 'x.pdf'), join(dir, 'x.pdf'), '--new-version'], {})
  assert.equal(again.code, 2)
  assert.match(again.stderr, /x\.pdf is given twice/)
  assert.equal(again.sent.length, 0)
})

test('a large file carries replaces_attachment_id in its upload link request', async () => {
  const name = 'film.mov'
  const result = await run(['--new-version'], {
    [LIST]: listing([{ id: REPORT, filename: name }]),
    [`POST /items/${ITEM_ID}/upload-links`]: { status: 201, body: { data: { upload_url: 'https://storage.example.test/private/tmp/f', finish_url: 'https://api.listspace.app/v1/uploads/lsu_f/' } } },
    'PUT /private/tmp/f': { status: 200 },
    'POST /uploads/lsu_f/': (sent) => attachedBody({ ...sent, body: { filename: name, replaces_attachment_id: REPORT } }),
  }, { [name]: new Uint8Array(MAX_FILE_BYTES + 1) })
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(result.sent[1]?.body, { filename: name, size_bytes: MAX_FILE_BYTES + 1, replaces_attachment_id: REPORT })
  assert.match(result.stdout, /as version 2/)
})

test('without a flag the CLI never lists the files and never sends replaces_attachment_id', async () => {
  const result = await run([], { [ATTACH]: attachedBody })
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(result.sent.map((s) => s.method), ['POST'])
  assert.equal('replaces_attachment_id' in (result.sent[0]?.body as object), false)
})
