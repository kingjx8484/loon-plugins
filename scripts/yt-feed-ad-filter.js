// 小夜 YouTube 信息流赞助商广告补充过滤 v3 (2026-12-30)
// v3: 加网页版分支。Safari 打开 youtube.com 时 browse/next/search
// 返回的是 JSON (不是 App 的 protobuf), 赞助商卡是
// richItemRenderer.content.adSlotRenderer 一类 renderer; 首屏
// HTML 里还有 ytInitialData 内嵌同一份 JSON。两处都按整类通用
// 广告 renderer 标记剔除 (adSlot / inFeedAdLayout / promoted* /
// displayAd 等, 不写死广告主), 解析异常一律原样放行。
// v2: 补 deferredUpdate 延迟下发路径 (停留时突然冒出的赞助商大卡,
// 实抓样本 60597: 10/49399797/32/1/6/1/50195462/1/153515154)。
// 判定按赞助商卡通用标记 (skip_ad_on_block / pagead 等), 不写死
// 广告主、不写 layout 名单 (3 张样本 layout 各不相同)。
// 背景: 二合一去广告 (kwoktszfung123 YouTube-AllInOne) 对 browse 信息流
// 只认已知广告 layout 清单 + "pagead" 自适应兜底, 新版赞助商卡
// (含 feed_ad / ad_badge / carousel_ad_card_metadata 标记) 漏网。
// 本脚本只做一件事: 在 browse/next/search 的 protobuf 响应里,
// 按二合一同款信封 schema 走到信息流条目, 把带强广告标记的
// element 卡片整条剔除。其它字段逐字节原样保留; 任何解析异常
// 一律原样放行 (fail-open), 绝不因脚本错误弄崩首页。
// 判定 (满足任一):
//   1) element layout 名含 ad/sponsored/promoted 词元
//   2) 强标记: carousel_ad_card_metadata / skip_ad_on_block
//   3) 中标记 >=2 个不同: feed_ad, ad_badge, pagead,
//      googleadservices, ad_break, sponsored
// 单个中标记不剔 (防误伤正常视频卡)。
"use strict";

// 信封 schema: 与二合一 response 脚本 cleanProto 的 A 表一致
var ENVELOPE = {
  browse: { 9: "browseUnion", 10: "continuationUnion" },
  next: { 7: "nextUnion", 8: "continuationUnion" },
  browseUnion: { 49399797: "sectionList", 58173949: "browseColumns", 153515154: "opaqueElement" },
  browseColumns: { 1: "tabUnion" },
  tabUnion: { 58174010: "tab" },
  tab: { 4: "sectionUnion" },
  nextUnion: { 51779735: "nextColumn" },
  nextColumn: { 1: "sectionUnion", 8: "sectionUnion" },
  sectionUnion: { 49399797: "sectionList" },
  continuationUnion: { 49399797: "sectionList", 51779776: "secondaryList" },
  sectionList: { 1: "sectionItem", 32: "deferredUpdate" },
  deferredUpdate: { 1: "deferredItems" },
  deferredItems: { 1: "itemSection", 6: "deferredSection" },
  deferredSection: { 1: "sectionItem" },
  secondaryList: { 1: "secondaryItem" },
  sectionItem: { 50195462: "itemSection" },
  secondaryItem: { 50195462: "itemSection" },
  itemSection: { 1: "contentItem" },
  contentItem: { 153515154: "cardElement" }
};
// 已知广告 renderer 字段号 (二合一 O 表): 整条剔除, 重复剔无害
var AD_FIELDS = {
  sectionItem: { 424701016: true, 55514441: true },
  secondaryItem: { 424701016: true, 73920376: true },
  contentItem: { 424701016: true, 73920376: true }
};
var STRONG = ["carousel_ad_card_metadata", "skip_ad_on_block"];
var MEDIUM = ["feed_ad", "ad_badge", "pagead", "googleadservices", "ad_break", "sponsored"];
var MAX_FIELDS = 200000;

function fail(msg) { var e = new Error(msg); e.ytFeedAd = true; throw e; }

function readVarint(buf, st) {
  var result = 0, mult = 1, n = 0;
  while (st.pos < buf.length && n++ < 10) {
    var b = buf[st.pos++];
    result += (b & 127) * mult;
    if (!Number.isSafeInteger(result)) fail("unsafe-varint");
    if (b < 128) return result;
    mult *= 128;
  }
  fail("invalid-varint");
}

function parseFields(buf, budget) {
  var st = { pos: 0 }, fields = [];
  while (st.pos < buf.length) {
    if (++budget.fields > MAX_FIELDS) fail("field-limit");
    var start = st.pos;
    var tag = readVarint(buf, st);
    var no = Math.floor(tag / 8), wire = tag & 7;
    if (!no) fail("invalid-tag");
    var payloadStart = st.pos, value = null;
    if (wire === 0) { value = readVarint(buf, st); payloadStart = st.pos; }
    else if (wire === 1) { st.pos += 8; }
    else if (wire === 2) {
      var len = readVarint(buf, st);
      if (!Number.isSafeInteger(len) || len < 0 || len > buf.length - st.pos) fail("truncated");
      payloadStart = st.pos;
      st.pos += len;
    }
    else if (wire === 5) { st.pos += 4; }
    else fail("unsupported-wire");
    if (st.pos > buf.length) fail("truncated");
    fields.push({ no: no, wire: wire, start: start, end: st.pos, payloadStart: payloadStart, value: value });
  }
  return fields;
}

function encodeVarint(n) {
  var out = [];
  do {
    var b = n % 128;
    n = Math.floor(n / 128);
    out.push(n > 0 ? b + 128 : b);
  } while (n > 0);
  return out;
}

function replaceChild(buf, field, newPayload) {
  var head = encodeVarint(field.no * 8 + 2).concat(encodeVarint(newPayload.length));
  var out = new Uint8Array(head.length + newPayload.length);
  out.set(head, 0);
  out.set(newPayload, head.length);
  return out;
}

function joinBytes(parts) {
  var total = 0, i;
  for (i = 0; i < parts.length; i++) total += parts[i].length;
  var out = new Uint8Array(total), off = 0;
  for (i = 0; i < parts.length; i++) { out.set(parts[i], off); off += parts[i].length; }
  return out;
}

function containsASCII(buf, str) {
  var n = str.length;
  if (buf.length < n) return false;
  var first = str.charCodeAt(0);
  outer: for (var i = 0; i <= buf.length - n; i++) {
    if (buf[i] !== first) continue;
    for (var j = 1; j < n; j++) if (buf[i + j] !== str.charCodeAt(j)) continue outer;
    return true;
  }
  return false;
}

// 提取 element layout 名: card -> 172660663 -> 1 -> 168777401 -> 3
// -> 172035250 -> 1 = "<layout>.eml-fe|<hex>"; 提取失败返回 ""
function layoutName(card, budget) {
  try {
    var path = [172660663, 1, 168777401, 3, 172035250, 1];
    var cur = card;
    for (var i = 0; i < path.length; i++) {
      var fields = parseFields(cur, budget), found = null;
      for (var j = 0; j < fields.length; j++) {
        if (fields[j].no === path[i] && fields[j].wire === 2) {
          if (found) return "";
          found = fields[j];
        }
      }
      if (!found) return "";
      cur = cur.subarray(found.payloadStart, found.end);
    }
    if (cur.length > 160) return "";
    var s = "";
    for (var k = 0; k < cur.length; k++) {
      if (cur[k] < 32 || cur[k] > 126) return "";
      s += String.fromCharCode(cur[k]);
    }
    var m = /^([a-z0-9_]+)\.eml-fe\|[0-9a-f]{16}$/.exec(s);
    return m ? m[1] : "";
  } catch (e) { return ""; }
}

function isAdCard(card, budget) {
  var layout = layoutName(card, budget);
  if (layout && /(^|_)(ad|ads|sponsored|promoted)(_|$)/.test(layout)) return true;
  var i;
  for (i = 0; i < STRONG.length; i++) if (containsASCII(card, STRONG[i])) return true;
  var hits = 0;
  for (i = 0; i < MEDIUM.length; i++) if (containsASCII(card, MEDIUM[i])) hits++;
  return hits >= 2;
}

// 返回 {body, removed, drop}: drop=true 表示本条目应被父级整条剔除
function clean(buf, type, budget, depth) {
  if (depth > 32) fail("depth-limit");
  var fields = parseFields(buf, budget);
  var childTypes = ENVELOPE[type] || {};
  var adFields = AD_FIELDS[type] || {};
  var parts = [], removed = 0;
  var itemTotal = 0, itemKept = 0; // itemSection 用
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    var raw = buf.subarray(f.start, f.end);
    if (adFields[f.no]) {
      if (f.wire !== 2) fail("ad-field-schema");
      removed++;
      continue;
    }
    var childType = childTypes[f.no];
    if (!childType || f.wire !== 2) { parts.push(raw); continue; }
    if (childType === "opaqueElement") { parts.push(raw); continue; }
    var payload = buf.subarray(f.payloadStart, f.end);
    if (childType === "cardElement") {
      if (isAdCard(payload, budget)) { removed++; continue; }
      parts.push(raw);
      continue;
    }
    var sub = clean(payload, childType, budget, depth + 1);
    removed += sub.removed;
    var isListItem = f.no === 1 &&
      (type === "sectionList" || type === "secondaryList" ||
       type === "itemSection" || type === "deferredItems");
    if (type === "itemSection" && f.no === 1) itemTotal++;
    if (isListItem && sub.drop) continue;
    if (type === "itemSection" && f.no === 1) itemKept++;
    // sectionItem/secondaryItem: 内层 itemSection 被剔空且无其它
    // renderer 字段时, 本条目整条剔 (drop 向上冒泡)
    if ((type === "sectionItem" || type === "secondaryItem") &&
        childType === "itemSection" && sub.drop) {
      var hasOther = fields.some(function (g) {
        return g.no >= 1000000 && g.no !== 50195462;
      });
      if (!hasOther) return { body: buf, removed: removed, drop: true };
    }
    parts.push(sub.removed > 0 ? replaceChild(buf, f, sub.body) : raw);
  }
  var drop = false;
  if (type === "itemSection") {
    var onlyMeta = fields.every(function (g) {
      return g.no === 1 || g.no === 4 || g.no === 8;
    });
    drop = removed > 0 && itemTotal > 0 && itemKept === 0 && onlyMeta;
  }
  return { body: removed > 0 ? joinBytes(parts) : buf, removed: removed, drop: drop };
}

// ---- 网页版 JSON 分支 ----
// 广告 renderer 判定按整类通用标记, 不写死广告主/layout 名单:
// adSlotRenderer / inFeedAdLayoutRenderer / displayAdRenderer /
// promotedSparklesWebRenderer / promotedVideoRenderer 等成熟
// 过滤清单 (uBlock 等) 隐藏的同一批 renderer, 在数据层整条剔除。
var AD_JSON_KEYS = {
  adSlotRenderer: true, inFeedAdLayoutRenderer: true,
  displayAdRenderer: true, actionCompanionAdRenderer: true,
  companionSlotRenderer: true, bannerPromoRenderer: true,
  statementBannerRenderer: true, mealbarPromoRenderer: true,
  searchPyvRenderer: true, compactPromotedVideoRenderer: true,
  playerAds: true, adPlacements: true, adSlots: true
};

function isAdJsonKey(key) {
  if (AD_JSON_KEYS[key]) return true;
  if (/^ads?[A-Z]/.test(key)) return true; // adSlot/adBreak/adsEngagementPanel...
  if (/^(promoted|sponsored)[A-Z]/.test(key)) return true;
  if (/Ad[A-Z][A-Za-z0-9]*Renderer$/.test(key)) return true; // inFeedAdLayout/displayAd...
  if (/AdsRenderer$/.test(key)) return true;
  return false;
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function hasDirectAdKey(obj) {
  if (!isPlainObject(obj)) return false;
  for (var k in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, k) && isAdJsonKey(k)) return true;
  }
  return false;
}

// item 类卡片里带广告徽章 (BADGE_STYLE_TYPE_AD) 也算赞助商卡;
// 只查 item 包装, 不查 section/shelf 容器, 防整段误伤。
// 创作者付费推广披露 (paidPromotionBadgeRenderer) 不在此列。
function hasAdBadge(node, depth, budget) {
  if (!node || typeof node !== "object" || depth > 24) return false;
  if (++budget.nodes > 20000) return false;
  var i, k;
  if (Array.isArray(node)) {
    for (i = 0; i < node.length; i++) {
      if (hasAdBadge(node[i], depth + 1, budget)) return true;
    }
    return false;
  }
  for (k in node) {
    if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
    if (k === "adBadgeRenderer" || k === "adBadge") return true;
    if ((k === "badgeStyle" || k === "style") &&
        node[k] === "BADGE_STYLE_TYPE_AD") return true;
    if (hasAdBadge(node[k], depth + 1, budget)) return true;
  }
  return false;
}

var ITEM_WRAPPERS = {
  richItemRenderer: true, videoRenderer: true, compactVideoRenderer: true,
  gridVideoRenderer: true, reelItemRenderer: true, lockupViewModel: true
};

function isAdJsonElement(el) {
  if (!isPlainObject(el)) return false;
  if (hasDirectAdKey(el)) return true;
  // richItemRenderer/richSectionRenderer 的 content 直接是广告 renderer
  var wrappers = ["richItemRenderer", "richSectionRenderer"];
  for (var i = 0; i < wrappers.length; i++) {
    var w = el[wrappers[i]];
    if (isPlainObject(w) && hasDirectAdKey(w.content)) return true;
  }
  if (hasDirectAdKey(el.content)) return true;
  for (var k in el) {
    if (Object.prototype.hasOwnProperty.call(el, k) && ITEM_WRAPPERS[k]) {
      if (hasAdBadge(el, 0, { nodes: 0 })) return true;
      break;
    }
  }
  return false;
}

// 广告子节点被删空后剩下的空包装 (空白卡/空段), 一并剔掉
function isEmptyWrapper(el) {
  if (!isPlainObject(el)) return false;
  function emptyObj(v) { return isPlainObject(v) && Object.keys(v).length === 0; }
  function emptyArr(v) { return Array.isArray(v) && v.length === 0; }
  var w;
  if (isPlainObject(el.richItemRenderer) && emptyObj(el.richItemRenderer.content)) return true;
  if (isPlainObject(el.richSectionRenderer)) {
    w = el.richSectionRenderer.content;
    if (emptyObj(w)) return true;
    if (isPlainObject(w) && isPlainObject(w.richShelfRenderer) &&
        emptyArr(w.richShelfRenderer.contents)) return true;
    if (isPlainObject(w) && isPlainObject(w.shelfRenderer) &&
        isPlainObject(w.shelfRenderer.content) &&
        isPlainObject(w.shelfRenderer.content.horizontalListRenderer) &&
        emptyArr(w.shelfRenderer.content.horizontalListRenderer.items)) return true;
  }
  if (isPlainObject(el.itemSectionRenderer) &&
      emptyArr(el.itemSectionRenderer.contents)) return true;
  return false;
}

function pruneJson(node, state, depth) {
  if (!node || typeof node !== "object") return node;
  if (depth > 200) fail("json-depth-limit");
  if (++state.nodes > 1000000) fail("json-node-limit");
  var i, k;
  if (Array.isArray(node)) {
    var out = [];
    for (i = 0; i < node.length; i++) {
      var el = node[i];
      if (isAdJsonElement(el)) { state.removed++; continue; }
      var before = state.removed;
      out.push(pruneJson(el, state, depth + 1));
      if (state.removed > before && isEmptyWrapper(el)) out.pop();
    }
    return out;
  }
  for (k in node) {
    if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
    if (isAdJsonKey(k)) { delete node[k]; state.removed++; continue; }
    node[k] = pruneJson(node[k], state, depth + 1);
  }
  return node;
}

function stringifyJsonSafe(obj) {
  // 转义 < 防 splicing 回 HTML 时字符串里的 </script> 提前闭合脚本
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function processJsonText(text) {
  var prefix = "";
  var body = text;
  if (body.indexOf(")]}'") === 0) {
    var nl = body.indexOf("\n");
    if (nl < 0) return null;
    prefix = body.slice(0, nl + 1);
    body = body.slice(nl + 1);
  }
  var data = JSON.parse(body);
  var state = { removed: 0, nodes: 0 };
  data = pruneJson(data, state, 0);
  if (!state.removed) return null;
  return { text: prefix + stringifyJsonSafe(data), removed: state.removed };
}

function isWebPageUrl(url) {
  return /^https:\/\/(?:www\.|m\.)youtube\.com\/(?:(?:results|watch|playlist)(?:\?[^#]*)?|feed\/[^#]*|\?[^#]*|)$/.test(url || "");
}

// 首屏 HTML: 定位 ytInitialData = {...}, 括号配平抠出 JSON,
// 剔完拼回去; 抠不出/解析失败一律原样放行。
function processHtmlText(text, url) {
  if (!isWebPageUrl(url) || typeof text !== "string") return null;
  if (text.indexOf("ytInitialData") < 0) return null;
  var m = /ytInitialData"?\]?\s*=\s*\{/.exec(text);
  if (!m) return null;
  var start = m.index + m[0].length - 1;
  var depth = 0, inStr = false, esc = false, end = -1;
  for (var i = start; i < text.length; i++) {
    var c = text.charAt(i);
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  if (end < 0) return null;
  var data;
  try { data = JSON.parse(text.slice(start, end)); } catch (e) { return null; }
  var state = { removed: 0, nodes: 0 };
  data = pruneJson(data, state, 0);
  if (!state.removed) return null;
  return {
    text: text.slice(0, start) + stringifyJsonSafe(data) + text.slice(end),
    removed: state.removed
  };
}

// 手写 UTF-8 编解码, 不依赖运行时是否有 TextDecoder/TextEncoder
function decodeUtf8(bytes) {
  var out = [], i = 0;
  while (i < bytes.length) {
    var b = bytes[i], cp, extra;
    if (b < 128) { cp = b; extra = 0; }
    else if ((b & 224) === 192) { cp = b & 31; extra = 1; }
    else if ((b & 240) === 224) { cp = b & 15; extra = 2; }
    else if ((b & 248) === 240) { cp = b & 7; extra = 3; }
    else fail("invalid-utf8");
    if (i + extra >= bytes.length) fail("invalid-utf8");
    for (var j = 1; j <= extra; j++) {
      var cb = bytes[i + j];
      if ((cb & 192) !== 128) fail("invalid-utf8");
      cp = cp * 64 + (cb & 63);
    }
    i += extra + 1;
    if (cp > 1114111) fail("invalid-utf8");
    if (cp >= 65536) {
      cp -= 65536;
      out.push(String.fromCharCode(55296 + Math.floor(cp / 1024), 56320 + (cp % 1024)));
    } else {
      out.push(String.fromCharCode(cp));
    }
  }
  return out.join("");
}

function encodeUtf8(str) {
  var bytes = [];
  for (var i = 0; i < str.length; i++) {
    var cp = str.charCodeAt(i);
    if (cp >= 55296 && cp <= 56319 && i + 1 < str.length) {
      var lo = str.charCodeAt(i + 1);
      if (lo >= 56320 && lo <= 57343) {
        cp = 65536 + (cp - 55296) * 1024 + (lo - 56320);
        i++;
      }
    }
    if (cp < 128) bytes.push(cp);
    else if (cp < 2048) bytes.push(192 + Math.floor(cp / 64), 128 + (cp % 64));
    else if (cp < 65536) {
      bytes.push(224 + Math.floor(cp / 4096),
        128 + (Math.floor(cp / 64) % 64), 128 + (cp % 64));
    } else {
      bytes.push(240 + Math.floor(cp / 262144),
        128 + (Math.floor(cp / 4096) % 64),
        128 + (Math.floor(cp / 64) % 64), 128 + (cp % 64));
    }
  }
  return new Uint8Array(bytes);
}

function endpointOf(url) {
  var m = /\/youtubei\/v1\/(browse|next|search)(?:\?[^#]*)?$/.exec(url || "");
  return m ? m[1] : null;
}

function processBody(bytes, url) {
  if (!bytes || !bytes.length) return null;
  var ep = endpointOf(url);
  if (!ep) {
    // 网页首屏 HTML (二进制模式兜底; 插件里 HTML 规则走字符串模式)
    if (!isWebPageUrl(url)) return null;
    var htmlOut = processHtmlText(decodeUtf8(bytes), url);
    if (!htmlOut) return null;
    return { body: encodeUtf8(htmlOut.text), removed: htmlOut.removed };
  }
  // 网页版 browse/next/search 返回 JSON; App 返回 protobuf。
  // JSON 首字节是 { 或 )]}' 前缀, protobuf 不会以此开头。
  var first = 0;
  while (first < bytes.length &&
         (bytes[first] === 32 || bytes[first] === 9 ||
          bytes[first] === 10 || bytes[first] === 13)) first++;
  if (first < bytes.length && (bytes[first] === 123 || bytes[first] === 41)) {
    var jsonOut = processJsonText(decodeUtf8(bytes));
    if (!jsonOut) return null;
    return { body: encodeUtf8(jsonOut.text), removed: jsonOut.removed };
  }
  var budget = { fields: 0 };
  var topType = ep === "next" ? "next" : "browse";
  var result = clean(bytes, topType, budget, 0);
  if (!result.removed) return null;
  // 复验: 清理结果必须能完整解析, 否则放弃改动
  parseFields(result.body, { fields: 0 });
  return { body: result.body, removed: result.removed };
}

// ---- Loon 入口 (Node 测试时跳过) ----
if (typeof $response !== "undefined" && typeof $done === "function") {
  try {
    var rawBody = $response.body;
    var bytes = null;
    if (rawBody instanceof Uint8Array) bytes = rawBody;
    else if (rawBody instanceof ArrayBuffer) bytes = new Uint8Array(rawBody);
    else if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView && ArrayBuffer.isView(rawBody)) {
      bytes = new Uint8Array(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
    }
    var url = (typeof $request !== "undefined" && $request.url) || "";
    if (typeof rawBody === "string") {
      // 网页首屏 HTML 规则 (binary-body-mode=false)
      var htmlOut = processHtmlText(rawBody, url);
      if (htmlOut) $done({ body: htmlOut.text });
      else $done({});
    } else {
      var out = bytes ? processBody(bytes, url) : null;
      if (out) $done({ body: out.body });
      else $done({});
    }
  } catch (e) {
    $done({});
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    processBody: processBody, isAdCard: isAdCard, layoutName: layoutName,
    parseFields: parseFields, processJsonText: processJsonText,
    processHtmlText: processHtmlText, isAdJsonKey: isAdJsonKey
  };
}
