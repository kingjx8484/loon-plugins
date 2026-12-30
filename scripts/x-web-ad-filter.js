// 小夜 X 网页版去广告 v2 (2026-12-30)
// v2: 平板实测仍有广告漏网。插件加 x.com/twitter.com QUIC/UDP443
// 拒绝规则逼回 TCP+TLS (Safari 走 HTTP/3 时 MITM 脚本看不到响应);
// 判定加深: 非模块条目在 content 子树任意深度带 promotedMetadata
// 或 clientEventInfo.component=sponsored 也算推广。
// Safari 打开 x.com 时, 时间线走 GraphQL JSON (x.com/i/api/graphql/...),
// 推广帖的通用标记: entryId 以 promoted 开头, 或 itemContent 带
// promotedMetadata (uBlock / 成熟 Loon X 插件同款判定, 不写死广告主)。
// 覆盖所有 GraphQL 时间线类响应 (首页/关注/搜索/帖子详情/个人页/列表等)
// 与 guide 趋势接口: 递归过滤 entries/items 数组里的推广条目,
// 模块内推广 item 单独剔、剔空的模块整条删; cursor 分页条目永不动,
// 单条 entry (Replace/Pin) 不碰。无广告原样放行, 异常 fail-open。
// 原生 X App 证书固定, 流量不经 MITM, 本脚本管不到 (也别加 api.x.com)。
"use strict";

function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }

function hasPromotedMetadata(obj) {
  return isObj(obj) &&
    Object.prototype.hasOwnProperty.call(obj, "promotedMetadata");
}

// 条目本身是否推广: entryId 前缀, 或已知位置带 promotedMetadata
function isPromotedElement(el) {
  if (!isObj(el)) return false;
  var id = String(el.entryId || "").toLowerCase();
  if (id.indexOf("cursor-") === 0) return false;
  if (id.indexOf("promoted") === 0) return true;
  var content = isObj(el.content) ? el.content : null;
  var item = isObj(el.item) ? el.item : null;
  var spots = [
    content && content.itemContent,
    content && content.content,
    item && item.itemContent,
    item && item.content,
    content
  ];
  for (var i = 0; i < spots.length; i++) {
    if (hasPromotedMetadata(spots[i])) return true;
    // 趋势/推荐用户等: itemContent.trend / .user 带 promotedMetadata
    if (isObj(spots[i])) {
      for (var k in spots[i]) {
        if (Object.prototype.hasOwnProperty.call(spots[i], k) &&
            hasPromotedMetadata(spots[i][k])) return true;
      }
    }
  }
  // 多卡广告轮播模块
  if (content && content.displayType === "Carousel") return true;
  // 非模块条目: content 子树深处带推广标记也算 (新版式位置可能漂移);
  // 模块条目不走深查, 免得一个推广 item 拖死整个会话模块。
  if (content && !Array.isArray(content.items) &&
      deepHasPromoted(content, 0)) return true;
  return false;
}

function deepHasPromoted(node, depth) {
  if (!node || typeof node !== "object" || depth > 12) return false;
  var i, k;
  if (Array.isArray(node)) {
    for (i = 0; i < node.length; i++) {
      if (deepHasPromoted(node[i], depth + 1)) return true;
    }
    return false;
  }
  for (k in node) {
    if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
    if (k === "promotedMetadata") return true;
    if (k === "clientEventInfo" && isObj(node[k]) &&
        node[k].component === "sponsored") return true;
    if (deepHasPromoted(node[k], depth + 1)) return true;
  }
  return false;
}

// 过滤一个 entries/items 数组; 返回保留数组, 统计写进 stats
function filterArray(arr, stats) {
  var kept = [];
  for (var i = 0; i < arr.length; i++) {
    var el = arr[i];
    if (isPromotedElement(el)) { stats.removed++; continue; }
    // 模块内 items 里的推广条目单独剔
    var content = isObj(el) && isObj(el.content) ? el.content : null;
    if (content && Array.isArray(content.items)) {
      var before = content.items.length;
      content.items = filterArray(content.items, stats);
      if (content.items.length === 0 && before > 0) {
        stats.removed++;
        continue;
      }
    }
    kept.push(el);
  }
  return kept;
}

function walk(node, stats, depth) {
  if (!node || typeof node !== "object" || depth > 40) return;
  if (++stats.nodes > 2000000) return;
  var i, k;
  if (Array.isArray(node)) {
    for (i = 0; i < node.length; i++) walk(node[i], stats, depth + 1);
    return;
  }
  for (k in node) {
    if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
    if (k === "entry") continue; // Replace/Pin 单条指令不碰
    var v = node[k];
    if ((k === "entries" || k === "items") && Array.isArray(v)) {
      node[k] = filterArray(v, stats);
      // 过滤后继续往下走, 处理嵌套模块里的 entries
      walk(node[k], stats, depth + 1);
    } else {
      walk(v, stats, depth + 1);
    }
  }
}

function processText(text) {
  if (typeof text !== "string" || !text) return null;
  // 快速预检: 没有推广标记直接放行, 不解析大 JSON
  if (text.indexOf("promotedMetadata") < 0 &&
      text.indexOf('"promoted') < 0 &&
      text.indexOf('"sponsored"') < 0 &&
      text.indexOf('"Carousel"') < 0) return null;
  var data = JSON.parse(text);
  var stats = { removed: 0, nodes: 0 };
  walk(data, stats, 0);
  if (!stats.removed) return null;
  return { text: JSON.stringify(data), removed: stats.removed };
}

if (typeof $response !== "undefined" && typeof $done === "function") {
  try {
    var out = processText($response.body);
    if (out) $done({ body: out.text });
    else $done({});
  } catch (e) {
    $done({});
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { processText: processText, isPromotedElement: isPromotedElement };
}
