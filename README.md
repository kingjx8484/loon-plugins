# Loon Plugins（小夜合并版）

## YouTube 去广告全家桶

整合 teaoea（主站 YouTube 去广告/后台播放/字幕翻译/UP主屏蔽）与 Maasea/可莉（YouTube Music 去广告/后台播放/底栏精简/歌词翻译），另合并小夜信息流赞助商广告补充过滤（browse/next/search 里带强广告标记的赞助商卡整条剔除，App protobuf 与网页 JSON 双分支；Safari 网页版首屏 HTML 的 ytInitialData 同步剔除赞助商卡）。

导入链接（jsDelivr 镜像）：

```
https://cdn.jsdelivr.net/gh/kingjx8484/loon-plugins@main/YouTube-Merged.plugin
```

需开启 MitM 并信任证书。原作者：kwoktszfung123 / teaoea / Maasea。

## X 网页版去广告

Safari 打开 x.com 时过滤 GraphQL 时间线响应，整条剔除推广帖（promotedMetadata 标记）、多卡广告轮播与推广趋势，覆盖首页、关注、搜索、帖子详情、个人页与列表。原生 X App 证书固定，只管网页版。

导入链接（jsDelivr 镜像）：

```
https://cdn.jsdelivr.net/gh/kingjx8484/loon-plugins@main/X-Web-AdBlock.plugin
```

需开启 MitM 并信任证书。
