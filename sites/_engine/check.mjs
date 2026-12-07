#!/usr/bin/env node
// The gate every site passes before it is deployed: what an AdSense reviewer
// looks for, checked on the built files rather than promised in a README.
//
//   node sites/_engine/check.mjs dawo.es
//
// Fails (exit 1) when anything below is not true.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "./build.mjs";
import { auditSite } from "./seo.mjs";
import { adsenseFor, adsTxt, adsTxtLine, loaderTag, metaTag } from "./adsense.mjs";

const SITES = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIN_ARTICLES = 40;
// Owner, 13 Oct 2026: "Semua artikel yg kurang dr 1500 kata tambahkan" —
// every article at least 1,500 words, and so the library average too.
const MIN_WORDS = 1500; // every article
const MIN_AVG_WORDS = 1500; // the library as a whole
const BANNED = /adsterra|highperformanceformat|effectivecpmnetwork|effectivegatecpm|profitableratecpm|popads|propellerads|lorem ipsum/i;

/** Pages every site must have, by language. Each entry: any one of these slugs. */
const REQUIRED_PAGES = {
  es: [["sobre-nosotros"], ["contacto"], ["politica-de-privacidad"], ["politica-de-cookies"], ["aviso-legal"], ["terminos-y-condiciones"], ["descargo-de-responsabilidad"]],
  en: [["about"], ["contact"], ["privacy-policy", "privacy"], ["terms", "terms-of-use"], ["disclaimer"]],
  // Germany: Impressum (§ 5 DDG) and Datenschutzerklärung are mandatory.
  de: [["ueber-uns"], ["kontakt"], ["impressum"], ["datenschutz"], ["cookie-richtlinie"], ["nutzungsbedingungen"], ["haftungsausschluss"]],
};

export async function check(domain) {
  let failed = 0;
  const ok = (cond, what, detail = "") => {
    if (!cond) failed++;
    console.log(`  ${cond ? "ok  " : "FAIL"}  ${what}${!cond && detail ? `\n        ${detail}` : ""}`);
    return cond;
  };
  let manualSnippets = null;
  console.log(`\n=== ${domain} ===`);
  const { site, articles, categories, pages, out } = await build(domain, { quiet: true });

  // Content
  ok(articles.length >= MIN_ARTICLES, `at least ${MIN_ARTICLES} articles (${articles.length})`);
  const short = articles.filter((a) => a.words < MIN_WORDS);
  ok(short.length === 0, `every article has ${MIN_WORDS}+ words`, short.map((a) => `${a.file}: ${a.words}`).join(", "));
  const avg = Math.round(articles.reduce((n, a) => n + a.words, 0) / Math.max(1, articles.length));
  ok(avg >= MIN_AVG_WORDS, `average length ${MIN_AVG_WORDS}+ words (${avg})`);
  const norm = (t) => t.toLowerCase().normalize("NFD").replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
  const titles = new Map();
  for (const a of articles) {
    const k = norm(a.title);
    titles.set(k, [...(titles.get(k) || []), a.file]);
  }
  const dup = [...titles.values()].filter((v) => v.length > 1);
  ok(dup.length === 0, "no two articles share a title", dup.map((d) => d.join(" = ")).join("; "));
  const badDesc = articles.filter((a) => a.description.length < 70 || a.description.length > 200);
  ok(badDesc.length === 0, "every description is 70–200 characters", badDesc.map((a) => `${a.file}: ${a.description.length}`).join(", "));
  const thinCats = categories.filter((c) => c.articles.length < 3);
  ok(thinCats.length === 0, "every category has 3+ articles", thinCats.map((c) => `${c.slug}: ${c.articles.length}`).join(", "));

  // Required pages
  const have = new Set(pages.map((p) => p.slug));
  for (const alts of REQUIRED_PAGES[site.lang] || REQUIRED_PAGES.en) {
    ok(alts.some((s) => have.has(s)), `page /${alts[0]}/ exists`);
  }
  const thinPages = pages.filter((p) => p.words < 150);
  ok(thinPages.length === 0, "no thin legal/about page (150+ words each)", thinPages.map((p) => `${p.slug}: ${p.words}`).join(", "));

  // Ecosystem page (owner, 18 Oct 2026): every site promotes axto.io and
  // xaa.es on its own page, in its own words — never a copy of another site's.
  if (site.promo) {
    const promoPage = pages.find((p) => p.slug === site.promo.slug);
    const src = readFileSync(join(SITES, domain, "content", "pages", `${site.promo.slug}.md`), "utf8");
    ok(Boolean(promoPage) && promoPage.words >= 300, `ecosystem page /${site.promo.slug}/ has 300+ words (${promoPage?.words ?? 0})`);
    // Compare parsed hostnames, not a substring: "https://axto.io.evil.example"
    // must not count as a link to axto.io.
    const hosts = new Set([...src.matchAll(/\]\((https:\/\/[^)\s]+)\)/g)].map((m) => {
      try {
        return new URL(m[1]).hostname;
      } catch {
        return "";
      }
    }));
    ok(hosts.has("axto.io") && hosts.has("xaa.es"), "ecosystem page links axto.io and xaa.es");
    ok(site.promo.label.startsWith("✦"), `ecosystem menu label starts with ✦ ("${site.promo.label}")`);
    const shingles = (t) => {
      const w = t.toLowerCase().replace(/^---[\s\S]*?---/, "").replace(/https?:\/\/\S+/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const out = new Set();
      for (let i = 0; i + 6 <= w.length; i++) out.add(w.slice(i, i + 6).join(" "));
      return out;
    };
    const mine = shingles(src);
    const copies = [];
    for (const other of readdirSync(SITES)) {
      if (other === domain || other.startsWith("_") || !existsSync(join(SITES, other, "site.json"))) continue;
      const o = JSON.parse(readFileSync(join(SITES, other, "site.json"), "utf8"));
      const f = o.promo && join(SITES, other, "content", "pages", `${o.promo.slug}.md`);
      if (!f || !existsSync(f)) continue;
      const theirs = shingles(readFileSync(f, "utf8"));
      const shared = [...mine].filter((x) => theirs.has(x)).length;
      if (shared / Math.max(1, Math.min(mine.size, theirs.size)) > 0.1) copies.push(`${other} (${shared} shared 6-word runs)`);
    }
    ok(copies.length === 0, "ecosystem page is worded differently from every other site's", copies.join(", "));
  }

  // AdSense — a site prepared before its account exists has none yet. Since 7 Nov 2026 a site may authorise several
  // accounts (adsense-stack.json): one meta tag and one ads.txt line per account, and exactly one loader, the primary
  // account in site.json.
  const ad = adsenseFor(domain, site.adsense || "");
  if (site.adsense) {
    ok(/^ca-pub-\d{16}$/.test(site.adsense), `AdSense account looks real (${site.adsense})`);
    ok(ad.accounts.every((a) => /^ca-pub-\d{16}$/.test(a)), `every stacked account looks real (${ad.accounts.length})`);
    ok(ad.primary === site.adsense, "site.json \"adsense\" is the primary account of adsense-stack.json", `${site.adsense} ≠ ${ad.primary}`);
    ok(readFileSync(join(out, "ads.txt"), "utf8") === adsTxt(ad.accounts), `ads.txt authorises exactly the ${ad.accounts.length} account(s), one line each`);
    const manualFile = join(SITES, domain, "ADSENSE.txt");
    if (ok(existsSync(manualFile), "ADSENSE.txt holds the three snippets")) {
      const manual = readFileSync(manualFile, "utf8");
      const loaders = [...manual.matchAll(/<script async src="https:\/\/pagead2\.googlesyndication\.com\/pagead\/js\/adsbygoogle\.js\?client=[^"]+"\s+crossorigin="anonymous"><\/script>/g)].map((m) => m[0].replace(/\s+/g, " "));
      manualSnippets = {
        metas: [...manual.matchAll(/<meta name="google-adsense-account" content="[^"]+">/g)].map((m) => m[0]),
        loaders,
        adsTxt: [...manual.matchAll(/^google\.com, pub-\d{16}, DIRECT, f08c47fec0942fa0$/gm)].map((m) => m[0]),
      };
      ok(
        JSON.stringify(manualSnippets.metas) === JSON.stringify(ad.accounts.map(metaTag)) &&
          JSON.stringify(manualSnippets.loaders) === JSON.stringify(ad.loaders.map(loaderTag)) &&
          JSON.stringify(manualSnippets.adsTxt) === JSON.stringify(ad.accounts.map(adsTxtLine)),
        `ADSENSE.txt (${ad.loaders.length} code snippet(s), a meta tag and an ads.txt line per account) matches adsense-stack.json`,
        JSON.stringify(manualSnippets),
      );
    }
  } else {
    // Owner, 7 Dec 2026: a domain adsense-stack.json does not list is „di bersihkan total untuk nunggu di berikan kode
    // baru“ — no ads.txt, and (checked per page below) no loader and no google-adsense-account meta tag.
    ok(!ad, "adsense-stack.json lists no account for this domain, so it carries none", JSON.stringify(ad));
    ok(!existsSync(join(out, "ads.txt")), "no ads.txt (AdSense cleared until the owner gives a new code)");
  }

  // Every built HTML file
  const html = [];
  const walk = (d) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith(".html")) html.push(p);
    }
  };
  walk(out);
  const missingTag = [];
  const banned = [];
  const brokenLinks = new Set();
  const langWrong = [];
  for (const file of html) {
    const s = readFileSync(file, "utf8");
    const rel = file.slice(out.length);
    if (site.adsense && (!ad.accounts.every((a) => s.includes(metaTag(a))) || !ad.loaders.every((a) => s.includes(loaderTag(a))))) missingTag.push(rel);
    // The code snippets of adsense-stack.json and nothing else (27 Nov 2026: one per account, the primary first).
    else if (site.adsense && ((s.match(/adsbygoogle\.js\?client=/g) || []).length !== ad.loaders.length || s.indexOf(loaderTag(ad.primary)) !== s.indexOf('<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'))) missingTag.push(`${rel} (loaders: ${(s.match(/adsbygoogle\.js\?client=/g) || []).length}, expected ${ad.loaders.length}, primary first)`);
    if (!site.adsense && /adsbygoogle|google-adsense-account/.test(s)) missingTag.push(`${rel} (AdSense must be gone)`);
    if (BANNED.test(s)) banned.push(rel);
    if (!new RegExp(`<html[^>]*lang="${site.lang}`).test(s)) langWrong.push(rel);
    for (const m of s.matchAll(/href="(\/[^"#?]*)/g)) {
      const target = m[1];
      if (target.startsWith("/assets/")) continue;
      const exists = target.endsWith("/")
        ? existsSync(join(out, target, "index.html"))
        : existsSync(join(out, target));
      if (!exists) brokenLinks.add(`${target} (in ${rel})`);
    }
  }
  if (!site.adsense) ok(missingTag.length === 0, `none of the ${html.length} pages carries an AdSense loader or meta tag`, missingTag.slice(0, 5).join(", "));
  if (site.adsense) ok(missingTag.length === 0, `all ${html.length} pages carry every AdSense meta tag and one code snippet per account (primary first)`, missingTag.slice(0, 5).join(", "));
  ok(banned.length === 0, "no other ad network and no placeholder text anywhere", banned.slice(0, 5).join(", "));
  ok(langWrong.length === 0, `every page declares lang="${site.lang}"`, langWrong.slice(0, 5).join(", "));
  ok(brokenLinks.size === 0, "no internal link points at a missing page", [...brokenLinks].slice(0, 8).join(", "));

  // SEO (owner, 27 Oct 2026: "perbaiki dulu seluruh SEO websitenya … link xml sitemap dan file2
  // lain yg d butuhkan … backlink yg tidak melanggar adsense"): seo.mjs reads the built files the
  // way a search engine does — titles, snippets, canonicals, structured data, sitemap, robots,
  // manifest, llms.txt, security.txt and every link to the owner's other sites.
  const seo = auditSite(domain);
  const seoFails = seo.issues.filter((i) => i.level === "fail");
  const seoNotes = seo.issues.filter((i) => i.level === "warn");
  ok(seoFails.length === 0, `SEO: ${seo.pages} pages pass (titles ≤ 60, snippets ≤ 160, unique, canonical, JSON-LD, sitemap, machine files)`, seoFails.slice(0, 6).map((i) => `${i.where} — ${i.what}`).join("; "));
  for (const i of seoNotes.slice(0, 5)) console.log(`  note  SEO ${i.where} — ${i.what}`);

  return failed;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const domains = process.argv.slice(2);
  let failed = 0;
  for (const d of domains) failed += await check(d);
  console.log(failed ? `\n${failed} check(s) failed` : "\nALL OK");
  process.exit(failed ? 1 : 0);
}
