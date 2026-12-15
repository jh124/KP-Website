import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isLordsDay } from "../assets/products.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const products = JSON.parse(await readFile(new URL("../data/products.json", import.meta.url), "utf8"));
assert.ok(products.length > 0, "Expected books in the catalogue.");
assert.equal(new Set(products.map(book => book.slug)).size, products.length);
const paths = ["index.html", "about/index.html", "confessions/index.html", "support/index.html", ...products.map(book => `books/${book.slug}/index.html`)];
const htmlByFile = new Map(await Promise.all(paths.map(async filename => {
  const file = path.join(root, filename);
  return [file, await readFile(file, "utf8")];
})));
const titles = new Set();
let checkedLinks = 0;
for (const [file, html] of htmlByFile) {
  const title = html.match(/<title>(.*?)<\/title>/s)?.[1];
  assert.ok(title);
  assert.ok(!titles.has(title), `Duplicate page title: ${title}`);
  titles.add(title);
  assert.equal([...html.matchAll(/<h1\b/g)].length, 1, `Expected one H1: ${file}`);
  assert.doesNotMatch(html, /class="catalogue-category"|class="catalogue-price"|class="book-detail-link"|href="[^"]*#ebooks"[^>]*>Ebooks</);
  assert.match(html, /<meta name="description" content="[^"]+">/);
  assert.doesNotMatch(html, /name="robots" content="noindex|kp-preview-mode|preview-banner|data-preview-form|Purchasing is disabled in this preview\./);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, `Duplicate IDs: ${file}`);
  for (const match of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
    const href = match[1].replaceAll("&amp;", "&");
    if (/^(?:https?:|mailto:|data:|tel:)/.test(href)) continue;
    const url = new URL(href, `https://preview.test/${path.relative(root, file)}`);
    let target = path.join(root, decodeURIComponent(url.pathname));
    if (url.pathname.endsWith("/")) target = path.join(target, "index.html");
    await access(target);
    if (url.hash) {
      const targetHtml = htmlByFile.get(target) ?? await readFile(target, "utf8");
      assert.ok(targetHtml.includes(`id="${decodeURIComponent(url.hash.slice(1))}"`), `Missing anchor: ${href} in ${file}`);
    }
    checkedLinks++;
  }
}
const support = JSON.parse(await readFile(path.join(root, "data/support.json"), "utf8"));
const supportHtml = htmlByFile.get(path.join(root, "support/index.html"));
const expectedSupportOptions = [
  ["One-time gift", "oneTime", "Give once"],
  ["Monthly support", "monthlyFive", "Give $5 monthly"],
  ["Extra monthly support", "monthlyTwentyFive", "Give $25 monthly"],
  ["Insane monthly support", "monthlyHundred", "Give $100 monthly"],
];
const actualSupportOptions = [...supportHtml.matchAll(/<li class="support-option"><h2>(.*?)<\/h2>.*?<a class="support-button" href="([^"]+)">(.*?)<\/a><\/li>/g)];
assert.deepEqual(actualSupportOptions.map(([, title, href, label]) => [title, href, label]),
  expectedSupportOptions.map(([title, key, label]) => [title, support[key], label]));
assert.ok(supportHtml.includes(`href="${support.manage}">Manage or cancel monthly support</a>`));
assert.match(supportHtml, /Monthly support renews until canceled/);
// The records page shares the footer but has its own noindex policy.
const footerPages = new Map(htmlByFile);
footerPages.set("records/index.html", await readFile(path.join(root, "records/index.html"), "utf8"));
for (const [file, html] of footerPages) {
  const footer = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/)?.[1];
  assert.ok(footer, `Missing footer: ${file}`);
  assert.match(footer, /href="(?:\.\.\/|\.\/)+support\/" aria-label="Support Kidderminster Press">Support<\/a>/);
  assert.ok(footer.includes('href="mailto:jack@kidderminsterpress.com"'));
  const follow = footer.match(/<details class="footer-follow">\s*<summary>Follow<\/summary>([\s\S]*?)<\/details>/)?.[1];
  assert.ok(follow, `Missing Follow menu: ${file}`);
  const socials = [...follow.matchAll(/<a href="(https:[^"]+)" target="_blank" rel="noopener noreferrer">/g)];
  assert.deepEqual(socials.map(([, href]) => new URL(href).hostname),
    ["x.com", "www.instagram.com", "www.facebook.com", "www.youtube.com"], file);
}
for (const book of products) {
  const html = htmlByFile.get(path.join(root, `books/${book.slug}/index.html`));
  const description = html.match(/<section class="product-description"[^>]*>(.*?)<\/section>/s)?.[1];
  assert.ok(description, `Missing description: ${book.slug}`);
  const notes = [...html.matchAll(/<p class="bulk-discount-note">/g)];
  assert.equal(notes.length, book.bulkDiscountNote === false ? 0 : 1);
  if (book.bulkDiscountNote !== false) {
    assert.match(description, /<\/p>\s*<p class="bulk-discount-note">If you are ordering 10 or more copies, email <a href="mailto:jack@kidderminsterpress\.com">jack@kidderminsterpress\.com<\/a> to ask about a bulk discount\.<\/p>\s*(?:<p class="comparison-link">|$)/);
  }
  const schema = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
  const info = schema["@graph"].find(item => Array.isArray(item["@type"]) && item["@type"].includes("Book"));
  assert.equal(info.name, book.title);
  assert.equal(info.offers.price, book.salePrice ?? book.price);
  const regularPrice = book.salePrice ? `<s class="regular-price">$${book.price}</s> ` : "";
  assert.ok(html.includes(`<p class="print-price">${regularPrice}$${info.offers.price}<span>${book.currency}</span></p>`));
  assert.equal(info.offers.priceCurrency, "USD");
  assert.equal(info.numberOfPages, book.printPages);
  assert.deepEqual(info.editor.map(editor => editor.name), book.editors);
  if (book.luluCartWidget) {
    assert.ok(html.includes(`buy-button-id="${book.luluCartWidget.buyButtonId}" variant="button-only"></lulu-buy-button>`));
    assert.doesNotMatch(html, /<button class="add-to-cart"/);
  } else {
    assert.match(html, /<button class="add-to-cart"[^>]+disabled/);
    assert.doesNotMatch(html, /<lulu-buy-button/);
  }
  assert.ok(html.includes(`data-lulu-slot="${book.slug}"`));
  assert.match(html, /<lulu-buy-button data-purchase-controls /);
  assert.match(html, /class="purchase-widget-slot"[^>]*><lulu-buy-button[^>]*>[\s\S]*?<\/lulu-buy-button><p class="lords-day-message"/);
  assert.doesNotMatch(html, /<(?:main|article|section|div)\b[^>]*data-purchase-controls/);
  assert.doesNotMatch(html, /product-showcase/);
  assert.doesNotMatch(html, /class="product-lede"|class="contents-list|<details class="edition-disclosure"/);
  const editionDetails = html.match(/<dl class="edition-details">([\s\S]*?)<\/dl>/)?.[1];
  assert.ok(editionDetails);
  assert.deepEqual([...editionDetails.matchAll(/<dt>(.*?)<\/dt>/g)].map(match => match[1]), ["Format", "Page count", "Trim size", "First published", "This edition published"]);
  assert.ok(book.trimSize && book.originalPublication && book.editionPublicationYear);
  for (const format of ["pdf", "epub"]) {
    assert.ok(html.includes(`https://github.com/jh124/KP-Website/releases/latest/download/${book[format]}`));
    await access(path.join(root, "downloads", book[format]));
  }
  for (const slug of book.related) assert.ok(products.some(other => other.slug === slug));
}
const homepage = htmlByFile.get(path.join(root, "index.html"));
assert.doesNotMatch(homepage, /id="ebooks"|class="ebook-download"|English Presbyterian and Reformed works, in print and as free ebooks\.|Six editions · All available as free ebooks/);
assert.equal(isLordsDay(new Date(2026, 10, 22, 12)), true);
assert.equal(isLordsDay(new Date(2026, 10, 23, 12)), false);
assert.equal(isLordsDay(new Date(2026, 10, 21, 12)), false);
const js = await readFile(path.join(root, "assets/products.js"), "utf8");
assert.match(js, /visibilitychange/);
assert.match(js, /midnight\.setHours\(24, 0, 0, 0\)/);
assert.match(js, /data-lords-day-message/);
const sitemap = await readFile(new URL("../sitemap.xml", import.meta.url), "utf8");
for (const book of products) assert.ok(sitemap.includes(`/books/${book.slug}/`));
assert.doesNotMatch(sitemap, /records/);
for (const file of ["index.html", "about/index.html"]) {
  const html = htmlByFile.get(path.join(root, file));
  assert.match(html, /action="https:\/\/assets\.mailerlite\.com\//);
  assert.match(html, /groot\.mailerlite\.com\/js\/w\/webforms/);
}
console.log(`Verified ${products.length} production product pages, unique metadata, prices, credits, ${checkedLinks} local links/assets/anchors, release downloads, live purchase widgets, mailing forms, and Sunday purchasing policy.`);
