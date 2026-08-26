# Dayflow 离线地图资源

- `basemap/east-asia.pmtiles`：Protomaps Basemap v4 / OpenStreetMap Produced Work，来源为官方 Source Cooperative 镜像 `https://data.source.coop/protomaps/openstreetmap/v4.pmtiles`。
- 抽取范围：`95,20,135,50`；缩放级别：`0–9`；抽取工具：go-pmtiles 1.31.2。
- 文件 SHA-256：`23A1CD16788DA46F62B803B633963D6B2022AC649318AD048FC66466F9E9267F`。
- 地图数据依据 OpenStreetMap 数据生成，运行界面必须保留 `© OpenStreetMap contributors · Protomaps` 署名。
- `fonts/` 与 `sprites/` 来自 `protomaps/basemaps-assets`；字体使用 SIL Open Font License，图标资源使用其目录内所列许可。

这些文件只用于本机离线显示，不得在运行时回退到公共瓦片服务。
