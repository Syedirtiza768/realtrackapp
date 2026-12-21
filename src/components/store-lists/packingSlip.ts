import type { StoreOrder } from './storeOrdersApi';

const esc = (v: string | number | null | undefined) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function slipsHtml(orders: StoreOrder[], storeName: string): string {
  const pages = orders.map((o) => {
    const a = o.address;
    const to = [a.name, a.address1, a.address2, [a.city, a.state, a.zip].filter(Boolean).join(', '), a.country].filter(Boolean);
    return `<section>
      <header><h1>${esc(storeName)}</h1><p>Order ${esc(o.orderId)}<br>${esc(new Date(o.orderedAt).toLocaleDateString())}</p></header>
      <h2>Send to</h2><p class="to">${to.map(esc).join('<br>')}</p>
      <table><thead><tr><th>Quantity</th><th>Item</th><th>SKU</th></tr></thead><tbody>
      ${o.lines.map((l) => `<tr><td>${esc(l.quantity)}</td><td>${esc(l.title)}</td><td>${esc(l.sku)}</td></tr>`).join('')}
      </tbody></table></section>`;
  });
  return `<!doctype html><html><head><meta charset="utf-8"><title>Packing slips</title><style>
    body{font:14px/1.45 Arial,sans-serif;margin:0;color:#111}section{padding:12mm;page-break-after:always;break-after:page}section:last-child{page-break-after:auto;break-after:auto}
    header{display:flex;justify-content:space-between;border-bottom:1px solid #999}h1{font-size:20px}h2{font-size:12px;margin:16px 0 4px;color:#555}.to{font-size:18px;margin:0 0 20px}
    table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:6px;border-bottom:1px solid #ccc;vertical-align:top}</style></head><body>${pages.join('')}</body></html>`;
}

/** Prints one page per order, without leaving the page. */
export function printSlips(orders: StoreOrder[], storeName: string) {
  const frame = document.createElement('iframe');
  frame.title = 'Packing slips';
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
  frame.srcdoc = slipsHtml(orders, storeName);
  frame.onload = () => {
    frame.contentWindow?.addEventListener('afterprint', () => frame.remove());
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
  };
  document.body.append(frame);
}
