"use strict";
// Product catalogues: link products to your Meta catalog, sync, and send product messages customers can shop from.
PAGES.splice(PAGES.findIndex((p) => p[0] === "orders") + 1, 0, ["catalogPage", "🛍️", "Catalog"]);
async function catalogPage() {
  const d = (await api("catalog")).body || { products: [] }, isAdmin = me.role === "admin", picked = new Set();
  const sendForm = el("form", { class: "card row", onsubmit: async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
      const r = await send("catalog/send", { contact_id: Number(f.contact_id), text: f.text, header: f.header, product_ids: [...picked] }); r.ok && r.body.ok ? toast("Sent (" + r.body.status + ")") : alertErr({ body: r.body }); } },
    el("input", { name: "contact_id", type: "number", placeholder: "Contact ID", required: true, style: "width:120px" }), el("input", { name: "header", placeholder: "Header (several products)" }),
    el("input", { name: "text", placeholder: "Message, e.g. Here are our bestsellers", style: "flex:1;min-width:200px" }), el("button", { class: "primary" }, "Send selected products"));
  app.replaceChildren(el("h1", {}, "Catalog"),
    el("p", { class: "muted" }, "Products with a catalog content ID can be sent as WhatsApp product messages. Customers browse, add to cart and send the order in WhatsApp; it lands in Orders."),
    isAdmin ? el("div", { class: "card row" }, el("label", {}, "Meta catalog ID ", el("input", { value: d.catalog_id, onchange: async (e) => { const r = await send("catalog/settings", { catalog_id: e.target.value }, "PUT"); r.ok ? toast("Saved") : alertErr(r); } })),
      el("button", { onclick: async () => { const r = await send("catalog/sync"); r.ok ? (toast(`Synced ${r.body.synced} products`), catalogPage()) : alertErr(r); } }, "⟳ Sync from Meta")) : null,
    sendForm,
    el("table", {}, el("tr", {}, ["", "", "Product", "Price", "Catalog content ID"].map((h) => el("th", {}, h))),
      d.products.map((p) => el("tr", {}, el("td", {}, p.retailer_id ? el("input", { type: "checkbox", onchange: (e) => (e.target.checked ? picked.add(p.id) : picked.delete(p.id)) }) : null),
        el("td", {}, p.image_url ? el("img", { src: p.image_url, style: "width:40px;height:40px;object-fit:cover;border-radius:6px", alt: "" }) : null),
        el("td", {}, p.name), el("td", {}, `${p.price}${p.currency ? " " + p.currency : ""}`),
        el("td", {}, isAdmin ? el("input", { value: p.retailer_id || "", placeholder: "content ID", onchange: async (e) => { const r = await send(`catalog/products/${p.id}`, { retailer_id: e.target.value }, "PATCH"); r.ok ? toast("Saved") : alertErr(r); } }) : p.retailer_id || "")))));
}
