// 小夜 YouTube 信息流赞助商广告补充过滤 v2 (2026-12-25)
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

function endpointOf(url) {
  var m = /\/youtubei\/v1\/(browse|next|search)(?:\?[^#]*)?$/.exec(url || "");
  return m ? m[1] : null;
}

function processBody(bytes, url) {
  var ep = endpointOf(url);
  if (!ep || !bytes || !bytes.length) return null;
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
    var out = bytes ? processBody(bytes, url) : null;
    if (out) $done({ body: out.body });
    else $done({});
  } catch (e) {
    $done({});
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { processBody: processBody, isAdCard: isAdCard, layoutName: layoutName, parseFields: parseFields };
}
