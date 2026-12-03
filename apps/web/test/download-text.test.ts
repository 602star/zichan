import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadText, downloadTextChunks } from '../src/download-text.js';

const csv = '分类,备注,金额\n餐饮,"午餐，含饮料",12.50\n';
const mime = 'text/csv;charset=utf-8';

function mockDownload() {
  let blob: Blob;
  const anchor = { href: '', download: '', click: vi.fn(), remove: vi.fn() };
  vi.stubGlobal('document', { createElement: () => anchor, body: { appendChild: vi.fn() } });
  vi.spyOn(URL, 'createObjectURL').mockImplementation((value) => { blob = value as Blob; return 'blob:csv'; });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  return { anchor, bytes: async () => new Uint8Array(await blob.arrayBuffer()) };
}

async function* chunks() {
  yield '分类,备注,金额\n';
  yield '餐饮,"午餐，含饮料",12.50\n';
}

function expectCsvBytes(bytes: Uint8Array) {
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(new TextDecoder().decode(bytes.slice(3))).toBe(csv);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('UTF-8 CSV downloads', () => {
  it('adds an encoding marker to report and history downloads', async () => {
    const download = mockDownload();
    downloadText('中文报表.csv', csv, mime);
    expectCsvBytes(await download.bytes());
    expect(download.anchor.download).toBe('中文报表.csv');
    expect(download.anchor.click).toHaveBeenCalledOnce();
  });

  it('adds one marker to the Blob fallback for streamed transaction details', async () => {
    vi.stubGlobal('window', {});
    const download = mockDownload();
    await downloadTextChunks('流水明细.csv', chunks(), mime);
    expectCsvBytes(await download.bytes());
  });

  it('writes the marker before streamed data when saving directly to disk', async () => {
    const parts: string[] = [];
    const writer = {
      write: vi.fn(async (part: string) => { parts.push(part); }),
      close: vi.fn(async () => {}),
    };
    vi.stubGlobal('window', { showSaveFilePicker: async () => ({ createWritable: async () => writer }) });
    await downloadTextChunks('流水明细.csv', chunks(), mime);
    expectCsvBytes(new TextEncoder().encode(parts.join('')));
    expect(writer.close).toHaveBeenCalledOnce();
  });

  it.each(['application/json', 'text/markdown;charset=utf-8', 'text/plain;charset=utf-8'])('preserves %s downloads', async (type) => {
    const download = mockDownload();
    const content = '中文内容';
    downloadText('export.txt', content, type);
    expect(await download.bytes()).toEqual(new TextEncoder().encode(content));
  });
});
