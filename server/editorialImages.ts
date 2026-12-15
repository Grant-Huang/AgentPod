import JSZip from 'jszip';
import { SaxesParser } from 'saxes';

export interface EditorialImage {
  data: string;
  ratio: number;
  svg?: { xml: string; fallback: Buffer };
}

const URI = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;
const SVG_NS = 'http://www.w3.org/2000/svg';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const STATIC_NODES = new Set([
  'svg', 'g', 'defs', 'marker', 'title', 'desc', 'clipPath',
  'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan',
  'linearGradient', 'radialGradient', 'stop',
]);
const GEOMETRY_AND_TEXT = new Set([
  'id', 'viewBox', 'preserveAspectRatio', 'x', 'y', 'width', 'height', 'x1', 'x2', 'y1', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points', 'transform', 'opacity', 'fill-opacity', 'fill-rule',
  'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray',
  'stroke-dashoffset', 'stroke-opacity', 'vector-effect', 'dx', 'dy', 'text-anchor',
  'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing', 'dominant-baseline',
  'refX', 'refY', 'markerWidth', 'markerHeight', 'markerUnits', 'orient', 'gradientUnits',
  'gradientTransform', 'spreadMethod', 'offset', 'stop-opacity', 'clipPathUnits', 'clip-rule',
]);
const PAINT = /^(?:[A-Za-z]+|#[0-9a-f]{3,8}|(?:rgb|hsl)a?\([\d,.%\s+-]+\)|url\(#[A-Za-z0-9_.:-]+\))$/i;
const LOCAL_REFERENCE = /^(?:none|url\(#[A-Za-z0-9_.:-]+\))$/;
const REFERENCES = new Set(['marker-start', 'marker-mid', 'marker-end', 'clip-path']);

function staticSvg(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 240_000) return undefined;
  const xml = value.trim();
  const parser = new SaxesParser({ xmlns: true });
  let valid = true;
  let count = 0;
  let depth = 0;
  const reject = () => { valid = false; };
  parser.on('error', reject);
  parser.on('doctype', reject);
  parser.on('processinginstruction', reject);
  parser.on('xmldecl', ({ encoding }) => {
    if (encoding && encoding.toLowerCase() !== 'utf-8') reject();
  });
  parser.on('opentag', tag => {
    if (++count > 3_000 || ++depth > 32 || tag.uri !== SVG_NS || !STATIC_NODES.has(tag.local)
      || (count === 1 && tag.local !== 'svg')) reject();
    for (const attribute of Object.values(tag.attributes)) {
      const { local, uri, value: content } = attribute;
      if (uri === XMLNS_NS && local === 'xmlns' && content === SVG_NS) continue;
      if (uri) { reject(); continue; }
      if (GEOMETRY_AND_TEXT.has(local)) continue;
      if ((local === 'fill' || local === 'stroke' || local === 'stop-color') && PAINT.test(content)) continue;
      if (REFERENCES.has(local) && LOCAL_REFERENCE.test(content)) continue;
      reject();
    }
  });
  parser.on('closetag', () => { depth--; });
  try {
    parser.write(xml).close();
  } catch {
    return undefined;
  }
  return valid && count ? xml : undefined;
}

export function editorialImage(png: unknown, svg?: unknown): EditorialImage | undefined {
  if (typeof png !== 'string' || png.length > 2_000_000) return undefined;
  const match = URI.exec(png);
  if (!match) return undefined;
  const bytes = Buffer.from(match[1], 'base64');
  if (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
      || bytes.toString('ascii', 12, 16) !== 'IHDR') return undefined;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width > 8192 || height > 8192) return undefined;
  const safeSvg = staticSvg(svg);
  return safeSvg
    ? { data: `data:image/svg+xml;base64,${Buffer.from(safeSvg).toString('base64')}`,
        ratio: width / height, svg: { xml: safeSvg, fallback: bytes } }
    : { data: png, ratio: width / height };
}

export async function installSvgFallbacks(buffer: Buffer, images: Map<string, Buffer>): Promise<Buffer> {
  if (!images.size) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  // PptxGenJS writes the fallback PNG then its SVG as consecutive media parts.
  // In Node its PNG is a generic placeholder. Replace it with the provided preview.
  for (const vector of zip.file(/^ppt\/media\/image-\d+-\d+\.svg$/)) {
    const fallback = images.get(await vector.async('string'));
    const name = vector.name.replace(/-(\d+)\.svg$/, (_part, number: string) => `-${Number(number) - 1}.png`);
    if (!fallback || !zip.file(name)) throw new Error('SVG 版式图片缺少对应的 PNG 兜底');
    zip.file(name, fallback);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
