/** Excel uses the UTF-8 BOM to detect CSV encoding when opening a downloaded file. */
function downloadPrefix(mime: string): string {
  return mime.split(';')[0]?.trim().toLowerCase() === 'text/csv' ? '\ufeff' : '';
}

export function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([downloadPrefix(mime), content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

type FileWriter = {
  write(data: string): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
};

type FilePickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<{ createWritable(): Promise<FileWriter> }>;
};

export async function downloadTextChunks(
  filename: string,
  chunks: AsyncIterable<string>,
  mime: string,
): Promise<void> {
  const picker = (window as FilePickerWindow).showSaveFilePicker;
  if (picker) {
    const handle = await picker({
      suggestedName: filename,
      types: [{ description: 'CSV', accept: { [mime.split(';')[0] || 'text/plain']: ['.csv'] } }],
    });
    const writer = await handle.createWritable();
    try {
      const prefix = downloadPrefix(mime);
      if (prefix) await writer.write(prefix);
      for await (const chunk of chunks) await writer.write(chunk);
      await writer.close();
    } catch (error) {
      await writer.abort?.(error);
      throw error;
    }
    return;
  }
  const parts: string[] = [downloadPrefix(mime)];
  for await (const chunk of chunks) parts.push(chunk);
  const blob = new Blob(parts, { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
