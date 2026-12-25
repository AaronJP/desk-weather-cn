# 桌面天气组件（简体中文增强版）

基于 [yfl25565/desk-widgets](https://github.com/yfl25565/desk-widgets) 的 Cinnamon 天气桌面组件，针对简体中文用户和高分屏做了本地化与体验优化。适用于 Linux Mint / Cinnamon 桌面。

## 功能

- 小卡片：当前温度、天气状况，以及未来数日的高低温度与降雨概率
- **双击**小卡片展开详情；**双击**展开页空白处收起（避免单击误触）
- 展开后显示体感温度、湿度、风、日出日落、紫外线，以及「接下来 24 小时」的温度曲线和降雨概率
- 展开页下方为日月资料：月出月没、月相、月龄、农历、下一个节气、风向、阵风、雨量、气压、露点、云量、能见度等
- 展开页**单击** 7 日预报中的某一天，曲线与详细资料切换到该日；再次单击同一天回到「接下来 24 小时」
- 展开后也可用 ← → 方向键切换日期
- 支持摆放多个实例，各自设置不同城市
- **界面语言**可在设置面板的「简体中文 / 繁體中文」之间切换

## 相比原版的改动

1. **简体中文界面**：源码界面文字全面转为简体，并修正农历（`zh-CN-u-ca-chinese`）与「台/臺」地名归一化等逻辑细节。
2. **新增简繁语言选项**：设置面板新增「界面语言」下拉项（`language`），默认简体中文；通过 `lang.js` 的运行时转换层支持一键切换繁體中文。
3. **高分屏（HiDPI）坐标统一与 24 小时图表优化**：新增 `_u()` 统一 CSS 像素与 Clutter 实际像素，修复 UI 缩放为 2 时数据挤在卡片左半边、卡片尺寸反复累加的问题；图表 X 轴横贯整卡、Y 轴温度/降雨/时刻三层分离，不再重叠。
4. **放大页尺寸收紧**：压缩逐时图高度与整卡宽度/高度，展开后完整落在一屏内且不压任务栏。
5. **交互调整**：展开/收起改为**双击**触发以防误触；日期切换保持**单击**；移除放大页右上角无实际功能的 ✕ 符号。
6. **本地地名映射**：在 `weather.js` 中为常用坐标（如温州市）显示中文地名，而非经纬度数字。

## 安装

需要 Cinnamon 桌面（原作者在 Linux Mint 22.3 / Cinnamon 6.6 / X11 上开发）。

1. 克隆或下载本仓库，把 `desk-weather@local` 整个目录复制到 `~/.local/share/cinnamon/desklets/`：

```bash
git clone <本仓库地址>.git
cp -r desk-weather-cn ~/.local/share/cinnamon/desklets/desk-weather@local
```

2. 右键桌面 →「添加桌面小部件 / Applets and Desklets」→ 找到「天气」并添加；或重启 Cinnamon 后添加。

3. 右键天气卡片 →「设置」可调整城市、大小、背景不透明度与界面语言。

> 若之前已安装过原版组件，直接覆盖 `~/.local/share/cinnamon/desklets/desk-weather@local` 即可，原有的城市等设置会保留。

## 数据来源

- 天气实况与逐时/多日预报来自 [Open-Meteo](https://open-meteo.com/) 的 Forecast API（`api.open-meteo.com/v1/forecast`），数据授权为 CC BY 4.0，免费且无需申请密钥；仅会发送你设置的城市名或坐标。
- 城市坐标查询使用 [Open-Meteo](https://open-meteo.com/) 的 Geocoding API（`geocoding-api.open-meteo.com/v1/search`），并内置少量常用城市坐标以备用；同名地点会选人口最多的那个。
- 启用「用网路位置自动定位」时会向 [GeoJS](https://www.geojs.io/) 的 `get.geojs.io/v1/ip/geo.json` 查询 IP 所在城市；未开启自动定位时不会发出此请求。
- 月出月没、月相、月龄、太阳/月亮星座与节气由本机按 Jean Meeus《Astronomical Algorithms》的简化公式计算；农历使用系统内置的历法资料（简/繁体分别对应 `zh-CN-u-ca-chinese` / `zh-TW-u-ca-chinese`），不依赖外部服务。
- 简繁转换词典 `lang.js` 由 [OpenCC](https://github.com/byvoid/opencc)（Apache License 2.0）的 `s2twp` 配置生成。

## 授权

[MIT](LICENSE)（沿用原项目授权，并保留原作者版权声明）。
