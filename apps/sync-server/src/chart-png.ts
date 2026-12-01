/**
 * 服务端 PNG 图表：无第三方依赖的小型抗锯齿光栅器。
 *
 * 邮件客户端基本不支持内嵌 SVG 与 CSS 渐变，所以周报里的图是服务端画好的 PNG。
 * 图里只有形状，没有文字：服务端没有可靠的中文字体，数字、名称、图例由邮件 HTML
 * 表格负责，读屏与纯文本版本也因此不依赖图片。
 *
 * 抗锯齿用 4×4 超采样：每个像素取 16 个子样本的平均覆盖率，圆环外缘、内缘和扇区
 * 分隔缝都因此是平滑的，不会出现硬边毛刺。输出为带 alpha 的 PNG，深色模式下也干净。
 */
import { crc32, deflateSync } from 'node:zlib';

type Rgb = readonly [number, number, number];
type Sampler = (x: number, y: number) => Rgb | null;

const SUPERSAMPLE = 4;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function parseHexColor(hex: string): Rgb {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) throw new Error(`图表颜色必须是 #rrggbb：${hex}`);
  const value = Number.parseInt(match[1]!, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([length, body, checksum]);
}

export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 位深
  header[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // 过滤器 None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** 对每个像素做超采样，把 sampler 的覆盖率换成带 alpha 的像素。 */
export function rasterize(width: number, height: number, sample: Sampler): Uint8Array {
  const pixels = new Uint8Array(width * height * 4);
  const total = SUPERSAMPLE * SUPERSAMPLE;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let covered = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const color = sample(x + (sx + 0.5) / SUPERSAMPLE, y + (sy + 0.5) / SUPERSAMPLE);
          if (!color) continue;
          covered += 1;
          r += color[0];
          g += color[1];
          b += color[2];
        }
      }
      if (covered === 0) continue;
      const offset = (y * width + x) * 4;
      pixels[offset] = Math.round(r / covered);
      pixels[offset + 1] = Math.round(g / covered);
      pixels[offset + 2] = Math.round(b / covered);
      pixels[offset + 3] = Math.round((covered / total) * 255);
    }
  }
  return pixels;
}

export function pngDataUri(png: Buffer): string {
  return `data:image/png;base64,${png.toString('base64')}`;
}

export interface DonutPngSlice {
  /** 占比权重，只用来算角度；调用方负责保证它来自小数运算后的占比。 */
  weight: number;
  color: string;
}

/**
 * 环形图，12 点钟方向起顺时针。`size` 是显示尺寸（CSS 像素），实际输出 2 倍像素。
 * 超过一个扇区时，相邻扇区之间留一条约 1.5 CSS 像素宽的透明缝。
 */
export function renderDonutPng(slices: DonutPngSlice[], options: { size?: number; scale?: number; holeRatio?: number } = {}): Buffer {
  const size = options.size ?? 168;
  const scale = options.scale ?? 2;
  const holeRatio = options.holeRatio ?? 0.56;
  const pixelSize = size * scale;
  const center = pixelSize / 2;
  const outer = center - 0.5;
  const inner = outer * holeRatio;
  const visible = slices.filter((slice) => Number.isFinite(slice.weight) && slice.weight > 0);
  const sum = visible.reduce((acc, slice) => acc + slice.weight, 0);
  const gapPx = visible.length > 1 ? 0.75 * scale : 0;

  const arcs: { from: number; to: number; color: Rgb }[] = [];
  let cursor = 0;
  for (const slice of visible) {
    const from = cursor;
    cursor += (slice.weight / sum) * Math.PI * 2;
    arcs.push({ from, to: cursor, color: parseHexColor(slice.color) });
  }

  const sample: Sampler = (px, py) => {
    if (arcs.length === 0) return null;
    const dx = px - center;
    const dy = py - center;
    const distance = Math.hypot(dx, dy);
    if (distance > outer || distance < inner) return null;
    const angle = (Math.atan2(dx, -dy) + Math.PI * 2) % (Math.PI * 2);
    for (const arc of arcs) {
      if (angle < arc.from || angle >= arc.to) continue;
      // 缝宽按弧长算：离任一边界不足半条缝就留空，内外圈缝宽一致。
      if (gapPx > 0 && Math.min(angle - arc.from, arc.to - angle) * distance < gapPx / 2) return null;
      return arc.color;
    }
    return arcs[arcs.length - 1]!.color;
  };
  return encodePng(pixelSize, pixelSize, rasterize(pixelSize, pixelSize, sample));
}

export interface BarGroup {
  bars: { value: number; color: string }[];
}

/**
 * 分组柱状图：每组等宽，组内柱子并排，底部有一条基线。
 * 所有组共用同一个纵轴最大值，所以组间可直接比较高度。
 * 邮件里图下方的表格必须按同样的等分列写标签，因此这里不留左右边距。
 */
export function renderBarGroupsPng(groups: BarGroup[], options: { width?: number; height?: number; scale?: number; baselineColor?: string } = {}): Buffer {
  const width = options.width ?? 520;
  const height = options.height ?? 132;
  const scale = options.scale ?? 2;
  const pixelWidth = width * scale;
  const pixelHeight = height * scale;
  const baseline = pixelHeight - 1 * scale;
  const maxValue = Math.max(0, ...groups.flatMap((group) => group.bars.map((bar) => bar.value)).filter(Number.isFinite));
  const usable = baseline - 4 * scale;
  const groupWidth = pixelWidth / Math.max(groups.length, 1);
  const barWidth = Math.min(40 * scale, groupWidth / 4);
  const barGap = 8 * scale;
  const baselineColor = parseHexColor(options.baselineColor ?? '#d2cbbd');

  const rects: { left: number; right: number; top: number; color: Rgb }[] = [];
  groups.forEach((group, groupIndex) => {
    const rowWidth = group.bars.length * barWidth + Math.max(0, group.bars.length - 1) * barGap;
    const start = groupIndex * groupWidth + (groupWidth - rowWidth) / 2;
    group.bars.forEach((bar, barIndex) => {
      if (!(bar.value > 0) || maxValue <= 0) return;
      const barHeight = Math.max(3 * scale, (bar.value / maxValue) * usable);
      const left = start + barIndex * (barWidth + barGap);
      rects.push({ left, right: left + barWidth, top: baseline - barHeight, color: parseHexColor(bar.color) });
    });
  });

  const sample: Sampler = (px, py) => {
    for (const rect of rects) {
      if (px >= rect.left && px < rect.right && py >= rect.top && py < baseline) return rect.color;
    }
    if (py >= baseline && py < pixelHeight) return baselineColor;
    return null;
  };
  return encodePng(pixelWidth, pixelHeight, rasterize(pixelWidth, pixelHeight, sample));
}
