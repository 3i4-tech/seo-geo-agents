import { defaultTreeAdapter, parse, type DefaultTreeAdapterMap } from "parse5";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];

export interface Heading {
  level: number;
  text: string;
}

export interface Link {
  href: string;
  text: string;
}

export interface PageFacts {
  title: string | null;
  metaDescription: string | null;
  metaRobots: string | null;
  canonical: string | null;
  headings: Heading[];
  jsonLd: unknown[];
  links: Link[];
  textLength: number;
  wordCount: number;
}

export const LIMITS = {
  text: 2_000,
  headings: 200,
  links: 2_000,
  jsonLdBlocks: 50,
  jsonLdDepth: 64,
  depth: 512,
  textNodes: 20_000,
};

export type ParseFailure = "too_deep" | "parse_failed";

export class PageTooComplex extends Error {
  readonly code: ParseFailure;

  constructor(code: ParseFailure) {
    super(`page not parsed: ${code}`);
    this.code = code;
  }
}

const HIDDEN = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "head",
  "svg",
  "iframe",
  "object",
]);
const HEADING = /^h([1-6])$/;
const BLOCK = new Set(
  "p div li ul ol br h1 h2 h3 h4 h5 h6 td th tr table section article header footer nav main aside form blockquote dd dt figcaption".split(
    " ",
  ),
);

export const cleanText = (text: string, max = LIMITS.text): string =>
  text.toWellFormed().replaceAll("\u0000", "").replace(/\s+/g, " ").trim().slice(0, max);

const attr = (element: Element, name: string): string | null =>
  element.attrs.find((a) => a.name === name)?.value ?? null;

const isElement = (node: Node): node is Element => "tagName" in node;

const childrenOf = (node: Node): Node[] => ("childNodes" in node ? node.childNodes : []);

function* textPieces(root: Node, skipHidden: boolean, maxNodes = Infinity): Generator<string> {
  const stack: (Node | string)[] = [root];
  let visited = 0;
  while (stack.length > 0 && visited < maxNodes) {
    visited += 1;
    const item = stack.pop() ?? "";
    if (typeof item === "string") {
      yield item;
      continue;
    }
    if (item.nodeName === "#text") {
      if ("value" in item) yield item.value;
      continue;
    }
    if (isElement(item) && skipHidden && HIDDEN.has(item.tagName)) continue;
    const block = isElement(item) && BLOCK.has(item.tagName);
    if (block) stack.push(" ");
    const children = childrenOf(item);
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i] as Node);
    if (block) yield " ";
  }
}

function textOf(node: Node, skipHidden: boolean): string {
  const pieces: string[] = [];
  let size = 0;
  for (const piece of textPieces(node, skipHidden, LIMITS.textNodes)) {
    pieces.push(piece);
    size += piece.length;
    if (size > LIMITS.text * 8) break;
  }
  return cleanText(pieces.join(""));
}

function visibleText(node: Node): { length: number; words: number } {
  let length = 0;
  let words = 0;
  let pendingSpace = false;
  let inWord = false;
  for (const piece of textPieces(node, true)) {
    for (const word of piece.split(/(\s+)/)) {
      if (word === "") continue;
      if (/^\s/.test(word)) {
        pendingSpace = length > 0;
        inWord = false;
        continue;
      }
      if (!inWord) words += 1;
      length += word.length + (pendingSpace ? 1 : 0);
      pendingSpace = false;
      inWord = true;
    }
  }
  return { length, words };
}

const deeperThan = (value: unknown, limit: number): boolean => {
  if (typeof value !== "object" || value === null) return false;
  if (limit <= 0) return true;
  return Object.values(value).some((inner) => deeperThan(inner, limit - 1));
};

export function sanitizeJson(value: unknown): unknown {
  if (typeof value === "string") return value.toWellFormed().replaceAll("\u0000", "");
  if (Array.isArray(value)) return value.map(sanitizeJson);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key.toWellFormed().replaceAll("\u0000", ""),
        sanitizeJson(inner),
      ]),
    );
  return value;
}

function parseJsonLd(text: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { invalid: "not_json" };
  }
  if (deeperThan(value, LIMITS.jsonLdDepth)) return { invalid: "too_deep" };
  return sanitizeJson(value);
}

function parseDocument(html: string) {
  let depth = 0;
  return parse(html, {
    treeAdapter: {
      ...defaultTreeAdapter,
      onItemPush() {
        depth += 1;
        if (depth > LIMITS.depth) throw new PageTooComplex("too_deep");
      },
      onItemPop() {
        depth -= 1;
      },
    },
  });
}

export function extractPageFacts(html: string): PageFacts {
  const document = parseDocument(html);
  const facts: PageFacts = {
    title: null,
    metaDescription: null,
    metaRobots: null,
    canonical: null,
    headings: [],
    jsonLd: [],
    links: [],
    textLength: 0,
    wordCount: 0,
  };
  let body: Node | null = null;
  const stack: Node[] = [document];
  while (stack.length > 0) {
    const node = stack.pop() as Node;
    if (isElement(node)) {
      const tag = node.tagName;
      if (tag === "title" && facts.title === null && node.namespaceURI.endsWith("xhtml"))
        facts.title = textOf(node, false);
      else if (tag === "meta") {
        const name = attr(node, "name")?.trim().toLowerCase();
        const content = attr(node, "content");
        if (content !== null && name === "description" && facts.metaDescription === null)
          facts.metaDescription = cleanText(content);
        if (content !== null && name === "robots" && facts.metaRobots === null)
          facts.metaRobots = cleanText(content);
      } else if (tag === "link" && facts.canonical === null) {
        const rel = attr(node, "rel")?.toLowerCase().split(/\s+/) ?? [];
        const href = attr(node, "href");
        if (rel.includes("canonical") && href !== null) facts.canonical = cleanText(href);
      } else if (tag === "script") {
        const type = attr(node, "type")?.split(";")[0]?.trim().toLowerCase();
        if (type === "application/ld+json" && facts.jsonLd.length < LIMITS.jsonLdBlocks)
          facts.jsonLd.push(parseJsonLd([...textPieces(node, false)].join("")));
        continue;
      } else if (tag === "a") {
        const href = attr(node, "href");
        if (href !== null && facts.links.length < LIMITS.links)
          facts.links.push({ href: href.trim(), text: textOf(node, true).slice(0, 120) });
      } else if (tag === "body" && body === null) body = node;
      const heading = HEADING.exec(tag);
      if (heading !== null && facts.headings.length < LIMITS.headings)
        facts.headings.push({ level: Number(heading[1]), text: textOf(node, true) });
    }
    const children = childrenOf(node);
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i] as Node);
  }
  if (body !== null) {
    const text = visibleText(body);
    facts.textLength = text.length;
    facts.wordCount = text.words;
  }
  return facts;
}
