import { A2UI_FONTS, A2UI_INK, A2UI_SURFACE } from '../shared/a2uiTheme';
import { sanitizeExportFilename } from '../shared/a2uiFormat';

export interface ExportChartPngOptions {
  title: string;
  subtitle?: string;
  metaText?: string;
}

function findPrimaryChartSvg(container: HTMLElement): SVGSVGElement | null {
  const svgs = Array.from(container.querySelectorAll('svg'));
  let best: SVGSVGElement | null = null;
  let bestArea = 0;
  for (const svg of svgs) {
    const rect = svg.getBoundingClientRect();
    const area = rect.width * rect.height;
    // Skip tiny UI icons (lucide etc.)
    if (rect.width < 60 || rect.height < 40) continue;
    if (area > bestArea) {
      bestArea = area;
      best = svg;
    }
  }
  return best;
}

function inlineComputedStyles(source: SVGSVGElement, clone: SVGSVGElement): void {
  const srcNodes = [source, ...Array.from(source.querySelectorAll('*'))];
  const dstNodes = [clone, ...Array.from(clone.querySelectorAll('*'))];
  const props = [
    'fill',
    'fill-opacity',
    'stroke',
    'stroke-width',
    'stroke-dasharray',
    'stroke-opacity',
    'stroke-linecap',
    'opacity',
    'font-family',
    'font-size',
    'font-weight',
    'text-anchor',
    'dominant-baseline',
  ];

  for (let i = 0; i < srcNodes.length && i < dstNodes.length; i++) {
    const srcEl = srcNodes[i];
    const dstEl = dstNodes[i];
    const computed = window.getComputedStyle(srcEl);
    for (const prop of props) {
      const val = computed.getPropertyValue(prop);
      if (val && val !== 'normal' && val !== 'none' && !(dstEl as SVGElement).style.getPropertyValue(prop)) {
        // Preserve explicit transparent/none fills on shapes so backgrounds don't turn black
        if (prop === 'fill' && val === 'rgb(0, 0, 0)' && !srcEl.getAttribute('fill') && srcEl.tagName.toLowerCase() !== 'text' && srcEl.tagName.toLowerCase() !== 'tspan') {
          continue;
        }
        (dstEl as SVGElement).style.setProperty(prop, val);
      }
    }
    if (srcEl.tagName.toLowerCase() === 'text') {
      const explicitFill = computed.getPropertyValue('fill');
      if (!explicitFill || explicitFill === 'none') {
        (dstEl as SVGElement).style.setProperty('fill', A2UI_INK.primary);
      }
    }
  }
}

/**
 * 将渲染完成的 A2UI SVG 图表导出为 2x 高清白底 PNG（含标题、副标题与元信息脚注）。
 * 仅在检测到有效图表 SVG 时执行；无 SVG 或导出失败返回 false。
 */
export async function exportChartSvgToPng(
  container: HTMLElement,
  options: ExportChartPngOptions
): Promise<boolean> {
  const sourceSvg = findPrimaryChartSvg(container);
  if (!sourceSvg) return false;

  const rect = sourceSvg.getBoundingClientRect();
  const svgWidth = Math.max(120, Math.round(rect.width));
  const svgHeight = Math.max(80, Math.round(rect.height));

  const clone = sourceSvg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  clone.setAttribute('width', String(svgWidth));
  clone.setAttribute('height', String(svgHeight));
  if (!clone.getAttribute('viewBox')) {
    clone.setAttribute('viewBox', `0 0 ${svgWidth} ${svgHeight}`);
  }
  inlineComputedStyles(sourceSvg, clone);

  const svgMarkup = new XMLSerializer().serializeToString(clone);
  const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('SVG 图像解码失败'));
      image.src = svgUrl;
    });

    const scale = 2;
    const padX = 24;
    const padTop = 20;
    const titleHeight = 22;
    const subtitleHeight = options.subtitle ? 18 : 0;
    const headerGap = 12;
    const footerHeight = options.metaText ? 26 : 0;
    const padBottom = 16;

    const width = Math.max(svgWidth + padX * 2, 420);
    const height = padTop + titleHeight + subtitleHeight + headerGap + svgHeight + footerHeight + padBottom;

    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;

    const ctx = canvas.getContext('2d');
    if (!ctx) return false;

    ctx.scale(scale, scale);

    // Pure white card background
    ctx.fillStyle = A2UI_SURFACE.card;
    ctx.fillRect(0, 0, width, height);

    // Hairline outer frame
    ctx.strokeStyle = A2UI_SURFACE.grid;
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, width - 1, height - 1);

    // Title
    ctx.fillStyle = A2UI_INK.primary;
    ctx.font = `600 15px ${A2UI_FONTS.display}`;
    ctx.textBaseline = 'top';
    ctx.fillText(options.title, padX, padTop, width - padX * 2);

    // Subtitle
    let cursorY = padTop + titleHeight;
    if (options.subtitle) {
      ctx.fillStyle = A2UI_INK.muted;
      ctx.font = `400 11.5px ${A2UI_FONTS.sans}`;
      ctx.fillText(options.subtitle, padX, cursorY + 2, width - padX * 2);
      cursorY += subtitleHeight;
    }

    // Header divider
    const dividerY = cursorY + 6;
    ctx.strokeStyle = A2UI_SURFACE.divider;
    ctx.beginPath();
    ctx.moveTo(padX, dividerY);
    ctx.lineTo(width - padX, dividerY);
    ctx.stroke();

    // Chart SVG centered horizontally if canvas is wider
    const chartX = Math.round((width - svgWidth) / 2);
    const chartY = cursorY + headerGap;
    ctx.drawImage(img, chartX, chartY, svgWidth, svgHeight);

    // Footer meta line
    if (options.metaText) {
      const footerY = chartY + svgHeight + 6;
      ctx.strokeStyle = A2UI_SURFACE.divider;
      ctx.beginPath();
      ctx.moveTo(padX, footerY);
      ctx.lineTo(width - padX, footerY);
      ctx.stroke();

      ctx.fillStyle = A2UI_INK.muted;
      ctx.font = `400 11px ${A2UI_FONTS.sans}`;
      ctx.fillText(options.metaText, padX, footerY + 8, width - padX * 2);
    }

    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) return false;

    const pngUrl = URL.createObjectURL(pngBlob);
    const link = document.createElement('a');
    link.href = pngUrl;
    link.download = sanitizeExportFilename(options.title, 'png');
    link.click();
    URL.revokeObjectURL(pngUrl);
    return true;
  } catch {
    return false;
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
