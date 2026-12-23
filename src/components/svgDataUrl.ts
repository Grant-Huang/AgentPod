/** SVG 的数据地址：用 <img> 渲染，浏览器不会执行 SVG 里的脚本，也不会加载外部资源 */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
