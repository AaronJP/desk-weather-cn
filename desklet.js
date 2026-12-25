const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Graphene = imports.gi.Graphene;
const Meta = imports.gi.Meta;
const St = imports.gi.St;
const Desklet = imports.ui.desklet;
const DeskletManager = imports.ui.deskletManager;
const Main = imports.ui.main;
const Settings = imports.ui.settings;
const Weather = require("./weather");
const Icons = require("./icons");
const Astro = require("./astro");
const Lang = require("./lang");

const WIDTH = 270;
const PADDING = 14;
const ZOOM = 2;         // 点一下放大几倍
const MARGIN = 40;      // 放大时和萤幕边缘至少留多少
const GRID = 10;        // 组件宽高进位到这个的倍数，方便排版
const DAYS = [5, 7];    // 小卡片和放大页各显示几天
const FACTS = 250;      // 放大页下面的日月资料多高（放大两倍时的像素）
const DETAIL_WIDE = 1.25; // 放大页比小卡片等比例放大再宽多少，让 24 小时曲线更舒展
const HOURS = 24;       // 逐时图画几小时
const SLOT = 3;         // 每几小时标一次数字
const REFRESH = 15;     // 几分钟更新一次
const RELOCATE = 180;   // 自动定位时，几分钟重新定位一次
const STALE = 120;      // 资料超过几分钟没更新时提醒
const KEY_REPEAT = 150;     // 按住方向键时最快多久换一天（毫秒）
const MOVE = 450;       // 元件移动的动画长度（毫秒）
const STAGGER = 220;    // 依序出现的元件，最后一个比第一个晚多久（毫秒）
const INK = "#efefef";
const INK_2 = "#9c9c9c";
const LINE = "#383838";
const ALERT = "#fbb315";        // 只用于警示
const HEAT = "#e0703a";
const RAIN = "#338ced";

const degrees = n => `${Math.round(n)}°`;
const percent = n => n === null || n === undefined ? "—" : `${Math.round(n)}%`;

// 风速（km/h）-> 蒲福风级
function windLevel(speed) {
    const limits = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];
    const level = limits.findIndex(limit => speed < limit);
    return level < 0 ? 12 : level;
}

function uvLevel(uv) {
    return uv < 3 ? "低" : uv < 6 ? "中" : uv < 8 ? "高" : uv < 11 ? "很高" : "极高";
}

// 量过大小的文字换内容后，宽度会停在旧的长度，要另外请它重新排版
// 风从哪个方向吹来
function windFrom(degree) {
    return ["北", "东北", "东", "东南", "南", "西南", "西", "西北"][Math.round(degree / 45) % 8] + "风";
}

// 3600 秒 -> "1 小时 0 分"
function duration(seconds) {
    const minutes = Math.round(seconds / 60);
    return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

// 农历，例如 "十一月初十"。月份名称用一般月历上的写法
function lunarDate(date) {
    try {
        const parts = new Intl.DateTimeFormat(Lang.lunarLocale(), { timeZone: "UTC", month: "long", day: "numeric" })
            .formatToParts(new Date(date + "T12:00:00Z"));
        const part = type => (parts.find(item => item.type === type) || {}).value || "";
        const month = part("month").replace("冬月", "十一月").replace("腊月", "十二月").replace("臘月", "十二月");
        const day = Number(part("day")), digits = "一二三四五六七八九十";
        if (!month || !day) return "—";
        const name = day <= 10 ? "初" + digits[day - 1] : day < 20 ? "十" + digits[day - 11]
            : day === 20 ? "二十" : day < 30 ? "廿" + digits[day - 21] : "三十";
        return month + name;
    } catch (e) {
        return "—";
    }
}

function average(values) {
    const known = values.filter(value => value !== null && value !== undefined);
    return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}

function setText(label, text) {
    text = Lang.convert(text);
    if (label.get_text() === text) return;
    label.set_text(text);
    label.clutter_text.queue_relayout();
}

class WeatherDesklet extends Desklet.Desklet {
    constructor(metadata, deskletId) {
        super(metadata, deskletId);
        this._client = new Weather.Client();
        this._timer = 0;
        this._typing = 0;       // 城市打完字才去查
        this._place = null;     // {name, latitude, longitude, detected}
        this._locatedAt = 0;    // 上次尝试定位的时间（毫秒）
        this._campus = false;   // 连的是 IP 看不出位置的学术网路
        this._moving = 0;       // 换了网路，等它稳定后重新定位
        this._data = null;      // 最新的天气
        this._dataAt = 0;       // 什么时候读到的（毫秒）
        this._problem = null;   // 读不到时要显示的原因
        this._request = 0;      // 只采用最后一次查询的结果
        this._busy = false;
        this._day = null;       // 放大页选了哪一天，没选就是接下来 24 小时
        this._zoom = 1;         // 正在画的内容要放大几倍
        this._small = [0, 0];   // 缩回时的 [宽, 高]
        this._expanded = false;
        this._timeline = null;  // 元件正在移动时的计时器
        this._morph = null;     // 逐时图正在变形时的计时器
        this._dirty = false;    // 动画期间有新资料，播完再更新
        this._home = null;      // 放大时为了不超出萤幕而移动前的位置
        this._columns = [];     // 放大页可以点的 [日期, 元件]

        this.settings = new Settings.DeskletSettings(this, metadata.uuid, deskletId);
        this.settings.bind("city", "city", () => {
            if (!this._place || !this._place.detected) this._onCityChanged();      // 定位中就用不到
        });
        this.settings.bind("auto", "auto", () => this._onCityChanged());
        this.settings.bind("scale", "scale", () => this._build());
        this.settings.bind("opacity", "opacity", () => this._build());
        this.settings.bind("language", "language", () => {
            Lang.set(this.language);
            this.setHeader(Lang.convert("天气"));
            this._refresh();
        });

        Lang.set(this.language);
        this.setHeader(Lang.convert("天气"));
        this._stack = new St.Widget({ layout_manager: new Clutter.FixedLayout() });
        this._backdrop = new St.Widget({ visible: false });
        this._frame = new St.BoxLayout({ vertical: true });                     // 小卡片
        this._detail = new St.BoxLayout({ vertical: true, visible: false });    // 放大页
        for (const layer of [this._backdrop, this._frame, this._detail]) this._stack.add_actor(layer);
        this.setContent(this._stack);
        this.actor.connect("key-press-event", (actor, event) => this._onKey(event));
        this._lastKey = 0;      // 上次用方向键换天的时间
        this._typingWindow = null;  // 放大前正在打字的视窗
    }

    on_desklet_added_to_desktop() {
        // Cinnamon 重新载入后不会马上接收点击，要主动请它更新
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            DeskletManager.mouseTrackEnabled = -1;
            DeskletManager.checkMouseTracking();
            return GLib.SOURCE_REMOVE;
        });
        this._build();
        this._load();
        // 每分钟看一次，而不是等 15 分钟，这样电脑睡醒或网路恢复后很快就会更新
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
            if (this._problem || this._age() >= REFRESH) this._load();
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
        this._network = Gio.NetworkMonitor.get_default();
        this._networkId = this._network.connect("network-changed", (monitor, available) => {
            if (!available) return;
            if (this._problem) this._load();
            if (this.auto) this._onNetworkChanged();
        });
    }

    on_desklet_removed() {
        this._removed = true;
        for (const id of [this._timer, this._typing, this._moving]) if (id) GLib.source_remove(id);
        if (this._networkId) this._network.disconnect(this._networkId);
        this._client.destroy();
        this._stopMotion();
        this._stopMorph();
        this._releaseKeys();
        this.actor.remove_all_transitions();
        this._goHome();
        // 重新载入时，新组件会比这里先登记好设定；finalize 会把它一起删掉，所以要放回去
        const registered = Main.settingsManager.uuids[this.metadata.uuid];
        const current = registered[this.settings.instanceId];
        this.settings.finalize();
        if (current !== this.settings) registered[this.settings.instanceId] = current;
    }

    on_desklet_clicked(event) {
        if (this._timeline) return;
        const source = event && event.get_source();
        // 放大页点选某一天：单击即切换数据，避免误触
        const column = this._expanded && source && this._columns.find(([, actor]) => actor === source || actor.contains(source));
        if (column) {
            this._grabKeys();       // 中途点过别的视窗的话，键盘已经跟过去了
            this._pickDay(column[0]);
            return;
        }
        // 展开/收起只响应双击，避免单击误触
        const now = Date.now();
        const count = event && typeof event.get_click_count === "function" ? event.get_click_count() : 0;
        if (count < 2 && now - (this._lastClick || 0) > 400) {
            this._lastClick = now;
            return;
        }
        this._lastClick = 0;
        if (!this._expanded) {
            this._expand();
            return;
        }
        this._grabKeys();
        this._collapse();
    }

    // ---- 资料 ----

    _age() {
        return (Date.now() - this._dataAt) / 60000;
    }

    // 可能换了地方。连上网路时会连续通知好几次，所以等几秒再定位
    _onNetworkChanged() {
        if (this._moving) GLib.source_remove(this._moving);
        this._moving = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
            this._moving = 0;
            this._locatedAt = 0;
            this._load();
            return GLib.SOURCE_REMOVE;
        });
    }

    // 定位不到就沿用上次的位置，从来没定位到过才用设定的城市。
    // 在学术网路上 IP 看不出位置，改用设定的城市
    async _locate() {
        if (this.auto && Date.now() - this._locatedAt >= RELOCATE * 60000) {
            this._locatedAt = Date.now();
            try {
                const place = await this._client.detect();
                this._campus = !place;
                if (place) return place;
            } catch (e) {
                global.log("desk-weather: " + e.message);
                if (!this._place || !this._place.detected) this._locatedAt = 0;     // 下次更新时再试
            }
        }
        if (this.auto && this._campus && (!this._place || this._place.detected)) return this._client.locate(this.city);
        return this._place || this._client.locate(this.city);
    }

    _onCityChanged() {
        if (this._typing) GLib.source_remove(this._typing);
        this._typing = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
            this._typing = 0;
            this._place = null;
            this._locatedAt = 0;
            this._data = null;
            this._problem = null;
            this._day = null;
            this._busy = false;     // 前一个城市还没查完也不等了
            this._refresh();
            this._load();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _load() {
        if (this._busy || this._removed) return;
        this._busy = true;
        const request = ++this._request, isOld = () => this._removed || request !== this._request;
        let problem = null;
        try {
            const place = await this._locate();
            if (isOld()) return;
            const old = this._place;
            if (place && old && (place.latitude !== old.latitude || place.longitude !== old.longitude)) this._data = null;
            this._place = place;
            if (place) {
                const data = await this._client.forecast(place);
                if (isOld()) return;
                this._data = data;
                this._dataAt = Date.now();
            } else {
                problem = `找不到「${this.city.trim()}」`;
            }
        } catch (e) {
            if (isOld()) return;
            problem = "连不上天气服务";
            global.log("desk-weather: " + e.message);
        }
        this._busy = false;
        this._problem = problem;
        this._refresh();
    }

    // 那个城市现在的时间，格式和资料里的一样
    _localTime() {
        return new Date(Date.now() + this._data.offset * 1000).toISOString().slice(0, 16);
    }

    // 从今天开始的每一天
    _days() {
        if (!this._data) return [];
        const today = this._localTime().slice(0, 10);
        return this._data.days.filter(day => day.date >= today);
    }

    _dayName(date) {
        if (date === this._localTime().slice(0, 10)) return "今天";
        return "周" + "日一二三四五六"[new Date(date + "T00:00:00Z").getUTCDay()];
    }

    // 逐时图要画的小时：选了某天就是那一天，不然从现在开始
    _hours() {
        if (!this._data) return [];
        const from = this._day ? `${this._day}T00:00` : this._localTime().slice(0, 13) + ":00";
        const start = this._data.hours.findIndex(hour => hour.time >= from);
        return start < 0 ? [] : this._data.hours.slice(start, start + HOURS);
    }

    // ---- 画面 ----

    _px(n) {
        return Math.round(n * this.scale * this._zoom);
    }

    // CSS 里的 px 会被 St 乘上介面缩放倍率（HiDPI 通常是 2），
    // 而 set_size / set_position / 绘图坐标用的是 Clutter 实际像素，要乘上同一个倍率才对齐
    _u(n) {
        return Math.round(n * (St.ThemeContext.get_for_stage(global.stage).scale_factor || 1));
    }

    _label(text, size, color = INK, extra = "") {
        return new St.Label({
            text: Lang.convert(text),
            y_align: Clutter.ActorAlign.CENTER,
            style: `font-size: ${this._px(size)}px; color: ${color}; ${extra}`,
        });
    }

    // 左右两端对齐的一列
    _row(left, right, marginTop = 0) {
        const row = new St.BoxLayout({ style: `margin-top: ${this._px(marginTop)}px;` });
        row.add(left, { expand: true, x_fill: false, x_align: St.Align.START });
        row.add(right, { expand: false, x_align: St.Align.END });
        return row;
    }

    // 前面带色点的标题
    _dotLabel(text, color, size, key) {
        const box = new St.BoxLayout(), dot = this._px(8);
        box.add(this._tag(new St.Bin({
            style: `width: ${dot}px; height: ${dot}px; border-radius: ${dot / 2}px;` +
                `background-color: ${color}; margin-right: ${this._px(6)}px;`,
        }), "box", `${key}:dot`), { y_fill: false, y_align: St.Align.MIDDLE });
        box.add_actor(this._tag(this._label(text, size), "text", `${key}:name`));
        return box;
    }

    _icon(size, kind, night, key) {
        const area = new St.DrawingArea({ style: `width: ${this._px(size)}px; height: ${this._px(size)}px;` });
        area.connect("repaint", () => {
            const cr = area.get_context(), [width, height] = area.get_surface_size();
            Icons.draw(cr, Math.min(width, height), kind, night);
            cr.$dispose();
        });
        return this._tag(area, "box", key);
    }

    // 有新资料或过了一个小时：把目前的页面重画。大小固定，不会跳动
    _refresh() {
        if (this._removed) return;
        if (this._timeline) {
            this._dirty = true;
            return;
        }
        this._dirty = false;
        if (this._day && !this._days().some(day => day.date === this._day)) this._day = null;
        this._frame.show();         // 放大时小卡片是藏起来的，要先显示才量得准
        this._buildSmall();
        if (!this._expanded) return;
        this._frame.hide();
        this._buildDetail();
    }

    _build() {
        if (this._removed || !this._frame.get_stage()) return;      // 还没放上桌面，量不到高度
        if (this._expanded) this._finishCollapse();
        this._buildSmall();
    }

    // 城市名称旁边的字：平常是更新时间，有问题时说明原因
    _status() {
        if (!this._data) return [this._problem || "读取中…", !!this._problem];
        const time = this._data.now.time.slice(11);
        const isAway = this._data.offset !== GLib.DateTime.new_now_local().get_utc_offset() / 1e6;
        if (this._age() >= STALE) return [`⚠ ${time} 之后没有更新`, true];
        const source = !this.auto ? "" : this._place.detected ? "自动定位 · " : this._campus ? "学术网路 · " : "定位不到 · ";
        return [source + (isAway ? `当地 ${time}` : `${time} 更新`), false];
    }

    _buildSmall() {
        const page = this._frame;
        page.destroy_all_children();
        const padding = this._px(PADDING);
        // 内容的宽度，让加上左右内距后的总宽是 GRID 的倍数
        const inner = Math.ceil((this._px(WIDTH) + 2 * padding) / GRID) * GRID - 2 * padding;
        const setStyle = (top, bottom) => {
            page.style = `padding: ${top}px ${padding}px ${bottom}px; border-radius: ${this._px(12)}px;` +
                `background-color: rgba(25, 25, 25, ${this.opacity});`;
        };
        setStyle(padding, padding);
        this._titleRow(page, 14, 11, inner, null);
        this._summary(page, 62, 40, 14, 12, 8, false);
        this._dayStrip(page, inner, DAYS[0], 30, 12, 11);

        const [, height] = page.get_preferred_height(-1);
        const extra = Math.ceil(height / GRID) * GRID - height, top = Math.floor(extra / 2);
        setStyle(padding + top, padding + extra - top);
        // get_preferred_* 回传的是 Clutter 实际像素，已含 HiDPI 缩放
        const width = Math.ceil(page.get_preferred_width(-1)[1] / GRID) * GRID;
        this._small = [width, height + extra];
        if (!this._expanded) this._stack.set_size(...this._small);
    }

    _buildDetail() {
        const page = this._detail;
        this._detailSize = null;
        this._stopMorph();
        page.destroy_all_children();
        this._zoom = this._expandedZoom / ZOOM;     // 萤幕放不下两倍时，内容也一起缩
        // 宽度只由小卡片和放大倍率决定，不沿用上一次的实际排版尺寸，避免反复累加变大
        const width = Math.round(this._small[0] * DETAIL_WIDE * this._expandedZoom);
        const u = this._u(1);                        // CSS px -> Clutter 实际像素
        const padding = this._px(PADDING * ZOOM);    // CSS px
        const inner = Math.round(width / u) - 2 * padding;
        page.set_size(width, -1);                    // 宽度定死，高度交给内容
        this._backdrop.style = `border-radius: ${this._px(12 * ZOOM)}px; background-color: rgb(25, 25, 25);`;
        page.style = `padding: ${padding}px;`;

        this._titleRow(page, 20, 12, inner, null);   // 右上角不放关闭叉号，界面更整洁
        this._summary(page, 76, 50, 18, 13, 4, true);
        const plot = this._hourly(page, inner);
        this._dayStrip(page, inner, DAYS[1], 34, 13, 12);
        this._facts(page, inner);

        this._zoom = 1;
        this._sizePlot(plot);
        this._showFacts();
        // 用内容实际需要的高度决定卡片大小，get_preferred_height 已是 Clutter 实际像素
        const height = Math.ceil(page.get_preferred_height(width)[1] / GRID) * GRID;
        this._detailSize = [width, height];
        page.set_size(width, height);
        this._backdrop.set_size(width, height);
        this._stack.set_size(width, height);
    }

    _titleRow(page, titleSize, noteSize, inner, close) {
        const [status, alert] = this._status();
        const name = this._place ? this._place.name : this.city.trim() || "天气";
        const title = this._label(name, titleSize, INK, `font-weight: bold; max-width: ${Math.round(inner * 0.5)}px;`);
        const right = new St.BoxLayout();
        right.add_actor(this._tag(this._label(status, noteSize, alert ? ALERT : INK_2), "text", "status"));
        if (close) right.add_actor(close);
        const row = this._row(this._tag(title, "text", "title"), right);
        row.style = `height: ${this._px(titleSize * 1.6)}px;`;      // 中英文的高度不同，固定下来
        page.add_actor(row);
    }

    // 现在的天气：图示、温度，旁边是说明
    _summary(page, iconSize, tempSize, textSize, noteSize, marginTop, large) {
        const now = this._data && this._data.now, [today] = this._days();
        const [kind, text] = now ? Weather.describe(now.code) : ["cloudy", "—"];
        const row = new St.BoxLayout({ style: `margin-top: ${this._px(marginTop)}px; height: ${this._px(Math.max(iconSize, tempSize * 1.4))}px;` });
        const middle = { y_fill: false, y_align: St.Align.MIDDLE };
        const icon = this._icon(iconSize, kind, !!now && now.night, "icon");
        if (!now) icon._faint = true;
        icon.opacity = now ? 255 : 60;
        row.add(icon, middle);
        row.add(this._tag(this._label(now ? degrees(now.temp) : "—", tempSize, INK, `font-weight: bold; margin-left: ${this._px(10)}px;`), "text", "temp"), middle);

        const lines = [[text, textSize, INK, "font-weight: bold;", "text"],
            [today ? `${degrees(today.low)} – ${degrees(today.high)}` : " ", noteSize, INK_2, "", "range"],
            [today ? `降雨 ${percent(today.rain)}` : " ", noteSize, INK_2, "", "rain"]];
        const column = list => {
            const box = new St.BoxLayout({ vertical: true, style: `margin-left: ${this._px(large ? 26 : 14)}px;` });
            for (const [line, size, color, extra, key] of list)
                box.add_actor(this._tag(this._label(line, size, color, `height: ${this._px(size * 1.5)}px; ${extra}`), "text", key));
            row.add(box, middle);
        };
        column(lines);
        if (large) {
            const note = (line, key) => [now ? line() : " ", noteSize, INK_2, "", key];
            column([note(() => `体感 ${degrees(now.feels)}`, "feels"), note(() => `湿度 ${percent(now.humidity)}`, "humidity"),
                note(() => `风 ${windLevel(now.wind)} 级 · ${Math.round(now.wind)} km/h`, "wind")]);
            column([note(() => today ? `日出 ${today.sunrise}` : " ", "sunrise"), note(() => today ? `日落 ${today.sunset}` : " ", "sunset"),
                note(() => today && today.uv !== null ? `紫外线 ${Math.round(today.uv)} · ${uvLevel(today.uv)}` : " ", "uv")]);
        }
        page.add_actor(row);
    }

    // 未来几天并排。放大页的可以点，也多一行降雨机率
    _dayStrip(page, inner, count, iconSize, nameSize, noteSize) {
        const large = count === DAYS[1], days = this._days(), width = Math.floor(inner / count);
        const strip = new St.BoxLayout({ style: `margin-top: ${this._px(8)}px;` });
        if (large) this._columns = [];
        const center = { x_fill: false, x_align: St.Align.MIDDLE };
        for (let i = 0; i < count; i++) {
            const day = days[i];
            const column = new St.BoxLayout({ vertical: true, reactive: large && !!day, track_hover: large && !!day });
            const line = (text, size, color, key, extra = "") => column.add(
                this._tag(this._label(text, size, color, `height: ${this._px(size * 1.5)}px; ${extra}`), "text", `day${i}:${key}`), center);
            line(day ? this._dayName(day.date) : " ", nameSize, i ? INK_2 : INK, "name");
            const icon = this._icon(iconSize, day ? Weather.describe(day.code)[0] : "cloudy", false, `day${i}:icon`);
            icon.opacity = day ? 255 : 60;
            if (!day) icon._faint = true;
            column.add(icon, center);
            line(day ? `${degrees(day.low)} ${degrees(day.high)}` : " ", nameSize, INK, "temp");
            // 水滴加上降雨机率
            const rain = new St.BoxLayout({ style: `height: ${this._px(noteSize * 1.5)}px;` }), drop = this._icon(noteSize, "drop", false, `day${i}:drop`);
            rain.add(drop, { y_fill: false, y_align: St.Align.MIDDLE });
            rain.add_actor(this._tag(this._label(day ? percent(day.rain) : " ", noteSize, INK_2), "text", `day${i}:rain`));
            drop.visible = !!day;
            column.add(rain, center);
            if (large) {
                column._paint = () => {
                    const alpha = day && day.date === this._day ? 0.13 : column.hover ? 0.07 : 0;
                    column.style = `width: ${width}px; padding: ${pad}px 0; border-radius: ${radius}px;` +
                        `background-color: rgba(255, 255, 255, ${alpha});`;
                };
                const pad = this._px(5), radius = this._px(8);
                column.connect("notify::hover", column._paint);
                column._paint();
                if (day) this._columns.push([day.date, column]);
            } else {
                column.style = `width: ${width}px;`;
            }
            strip.add_actor(column);
        }
        page.add_actor(strip);
    }

    // ---- 日月和其他资料 ----

    // 每格是 [标题, key]，数值由 _showFacts 填
    _facts(page, inner) {
        const rows = [
            [["日出", "sunrise"], ["日落", "sunset"], ["白天长度", "daylight"], ["日照", "sunshine"]],
            [["月出", "moonrise"], ["月没", "moonset"], ["月相", "phase"], ["月龄", "age"]],
            [["太阳星座", "sign"], ["月亮星座", "moonSign"], ["农历", "lunar"], ["下一个节气", "term"]],
            [["风向", "direction"], ["阵风", "gust"], ["雨量", "rainfall"], ["气压", "pressure"]],
            [["露点", "dew"], ["云量", "cloud"], ["能见度", "visibility"], ["紫外线", "uv"]],
        ];
        page.add_actor(this._tag(new St.Bin({ style: `height: 1px; background-color: ${LINE}; margin-top: ${this._px(8)}px;` }), "box", "facts:line"));
        this._factTitle = this._tag(this._label(" ", 13, INK, `margin-top: ${this._px(5)}px;`), "text", "facts:title");
        page.add_actor(this._factTitle);
        this._factLabels = {};
        const width = Math.floor(inner / 4);
        for (const items of rows) {
            const row = new St.BoxLayout({ style: `margin-top: ${this._px(3)}px;` });
            for (const [name, key] of items) {
                const tile = new St.BoxLayout({ vertical: true, style: `width: ${width}px;` });
                tile.add_actor(this._tag(this._label(name, 11, INK_2), "text", `fact:${key}:name`));
                const value = new St.BoxLayout({ style: `height: ${this._px(19)}px;` });
                if (key === "phase") {
                    this._moonIcon = this._tag(new St.DrawingArea({ style: `width: ${this._px(16)}px; height: ${this._px(16)}px; margin-right: ${this._px(6)}px;` }), "box", "fact:phase:icon");
                    this._moonIcon.connect("repaint", () => this._drawMoon(this._moonIcon));
                    value.add(this._moonIcon, { y_fill: false, y_align: St.Align.MIDDLE });
                }
                const label = this._label(" ", 15, INK, "font-weight: bold;");
                value.add(this._tag(label, "text", `fact:${key}`), { y_fill: false, y_align: St.Align.MIDDLE });
                this._factLabels[key] = label;
                tile.add_actor(value);
                row.add_actor(tile);
            }
            page.add_actor(row);
        }
    }

    // 看的那天：选了某天就是那天，不然是今天和现在
    _showFacts() {
        if (!this._factLabels) return;
        const set = (key, text) => setText(this._factLabels[key], text === null || text === undefined ? "—" : text);
        const today = this._localTime().slice(0, 10), date = this._day || today, isNow = !this._day;
        const data = this._data, day = data && data.days.find(item => item.date === date);
        setText(this._factTitle, `${this._dayName(date)} ${Number(date.slice(5, 7))}/${Number(date.slice(8))}` + (isNow ? " · 现在" : ""));
        if (!data || !this._place) {
            for (const key in this._factLabels) set(key, null);
            this._moonPhase = null;
            this._moonIcon.queue_repaint();
            return;
        }
        const offset = data.offset * 1000, start = Date.parse(date + "T00:00:00Z") - offset;
        const at = isNow ? Date.now() : start + Astro.DAY / 2;      // 月相和星座看哪个时间
        const clock = ms => ms === null ? "这天没有" : new Date(ms + offset + 30000).toISOString().slice(11, 16);
        const { latitude, longitude } = this._place;

        set("sunrise", day && day.sunrise);
        set("sunset", day && day.sunset);
        set("daylight", day && day.daylight !== null ? duration(day.daylight) : null);
        set("sunshine", day && day.sunshine !== null ? `${(day.sunshine / 3600).toFixed(1)} 小时` : null);

        const moon = Astro.riseSet(Astro.moon, start, latitude, longitude);
        set("moonrise", clock(moon.rise));
        set("moonset", clock(moon.set));
        const phase = this._moonPhase = Astro.moonPhase(at);
        this._moonSouth = latitude < 0;
        this._moonIcon.queue_repaint();
        set("phase", `${phase.name} ${Math.round(phase.lit * 100)}%`);
        set("age", `${phase.age.toFixed(1)} 天`);

        set("sign", Astro.sunSign(at));
        set("moonSign", Astro.moonSign(at));
        set("lunar", lunarDate(date));
        const term = Astro.nextTerm(start);
        if (term) {
            const when = new Date(Date.parse(date + "T00:00:00Z") + term.days * Astro.DAY);
            set("term", term.days ? `${term.name} ${when.getUTCMonth() + 1}/${when.getUTCDate()}` : `${term.name}（当天）`);
        } else {
            set("term", null);
        }

        // 现在就用这个小时的数字，其他天用整天的
        const hours = data.hours.filter(hour => hour.time.startsWith(date));
        const hour = isNow && data.hours.find(item => item.time === this._localTime().slice(0, 13) + ":00");
        const pick = (key, combine) => hour ? hour[key] : hours.length ? combine(hours.map(item => item[key])) : null;
        const direction = hour ? hour.direction : day && day.direction;
        const gust = hour ? hour.gust : day && day.gust;
        set("direction", direction !== null && direction !== undefined ? windFrom(direction) : null);
        set("gust", gust !== null && gust !== undefined ? `${Math.round(gust)} km/h` : null);
        set("rainfall", day && day.rainfall !== null ? `${day.rainfall.toFixed(1)} mm` : null);
        const pressure = pick("pressure", average), dew = pick("dew", average), cloud = pick("cloud", average);
        const visibility = pick("visibility", values => Math.min(...values.filter(value => value !== null)));
        set("pressure", pressure !== null ? `${Math.round(pressure)} hPa` : null);
        set("dew", dew !== null ? degrees(dew) : null);
        set("cloud", cloud !== null ? percent(cloud) : null);
        set("visibility", visibility !== null && isFinite(visibility) ? `${visibility >= 10000 ? Math.round(visibility / 1000) : (visibility / 1000).toFixed(1)} km` : null);
        set("uv", day && day.uv !== null ? `${Math.round(day.uv)} · ${uvLevel(day.uv)}` : null);
    }

    // 月亮被照亮的部分。北半球渐盈时亮在右边
    _drawMoon(area) {
        const cr = area.get_context(), [width, height] = area.get_surface_size();
        const r = Math.min(width, height) / 2 - 0.5, phase = this._moonPhase;
        cr.translate(width / 2, height / 2);
        cr.setSourceRGB(0.27, 0.28, 0.31);
        cr.arc(0, 0, r, 0, 2 * Math.PI);
        cr.fill();
        if (phase) {
            const waning = phase.angle > 180;
            if (waning !== this._moonSouth) cr.scale(-1, 1);
            const turn = (waning ? 360 - phase.angle : phase.angle) * Math.PI / 180;
            cr.setSourceRGB(0.93, 0.93, 0.88);
            cr.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
            cr.save();
            cr.scale(Math.cos(turn) || 1e-6, 1);
            cr.arcNegative(0, 0, r, Math.PI / 2, -Math.PI / 2);
            cr.restore();
            cr.fill();
        }
        cr.$dispose();
    }

    // ---- 逐时图 ----

    _hourly(page, inner) {
        const row = new St.BoxLayout({ style: `margin-top: ${this._px(6)}px; height: ${this._px(20)}px;` });
        this._plotTitle = this._label(" ", 13, INK);
        row.add(this._plotTitle, { expand: true, x_fill: false, x_align: St.Align.START });
        row.add_actor(this._dotLabel("温度", HEAT, 11, "legend:heat"));
        row.add_actor(new St.Bin({ style: `width: ${this._px(14)}px;` }));
        row.add_actor(this._dotLabel("降雨机率", RAIN, 11, "legend:rain"));
        page.add_actor(row);

        // 由上到下：温度曲线、降雨的横列、几点
        const plot = new St.Widget({ layout_manager: new Clutter.FixedLayout() }), slots = HOURS / SLOT;
        const line = size => this._px(size * 1.5);
        plot._area = new St.DrawingArea();
        const u = this._u(1);
        plot._stroke = Math.max(1, this._px(2) * u);
        plot._sizes = {
            width: inner * u, slot: inner * u / slots,
            label: line(12) * u, small: line(11) * u,
            bars: this._px(20) * u, gap: this._px(4) * u, radius: this._px(3) * u,
        };
        plot.add_actor(this._tag(plot._area, "box", "plot"));
        const labels = (size, color) => Array.from({ length: slots }, () => {
            const label = this._label(" ", size, color);
            plot.add_actor(label);
            return label;
        });
        plot._temps = labels(12, INK);
        plot._rains = labels(11, INK_2);
        plot._hours = labels(11, INK_2);
        plot._area.connect("repaint", () => {
            const cr = plot._area.get_context();
            if (plot._shape) this._drawPlot(cr, plot, plot._shape);
            cr.$dispose();
        });
        page.add_actor(plot);
        this._plot = plot;
        return plot;
    }

    _sizePlot(plot) {
        const { width, small, bars, gap, label } = plot._sizes;
        const top = label + gap * 2;              // 温度数字上方留出与标题的间隔
        const hourBand = small + gap * 1.5;       // 底线下方给「几点」留空间
        const rainBand = bars + small + gap;      // 降雨横条、百分比，和与温度曲线的间隔
        const minHeight = top + label + gap + rainBand + hourBand;
        const height = Math.max(minHeight, this._px(90) * this._u(1));
        const u = this._u(1);
        plot.style = `margin-top: ${this._px(6)}px; width: ${Math.round(width / u)}px; height: ${Math.round(height / u)}px;`;
        plot._area.style = `width: ${Math.round(width / u)}px; height: ${Math.round(height / u)}px;`;
        // 降雨的底线，和温度曲线的上下范围：曲线始终在降雨百分比之上
        plot._base = height - hourBand;
        plot._low = plot._base - rainBand;
        plot._high = top;
        this._showHours(this._shape());
    }

    // 曲线和横条的高度，都换算成 0 到 1
    _shape() {
        const hours = this._hours(), temps = hours.map(hour => hour.temp);
        const least = Math.min(...temps), most = Math.max(...temps), spread = Math.max(4, most - least), middle = (least + most) / 2;
        const slots = Array.from({ length: HOURS / SLOT }, (_, i) => hours.slice(i * SLOT, (i + 1) * SLOT));
        return {
            temps: temps.map(temp => 0.5 + (temp - middle) / spread),
            rains: slots.map(slot => Math.max(0, ...slot.map(hour => hour.rain || 0)) / 100),
            labels: slots.map(slot => slot.length ? {
                temp: degrees(slot[0].temp), hour: `${Number(slot[0].time.slice(11, 13))} 时`,
                rain: percent(slot.every(hour => hour.rain === null) ? null : Math.max(...slot.map(hour => hour.rain || 0))),
            } : null),
        };
    }

    _pointX(plot, i) {
        return (i + SLOT / 2) * plot._sizes.width / HOURS;
    }

    _showHours(shape) {
        const plot = this._plot, { slot } = plot._sizes;
        let title = this._data ? "接下来 24 小时" : " ";
        if (this._day) title = `${this._dayName(this._day)} ${Number(this._day.slice(5, 7))}/${Number(this._day.slice(8))}`;
        setText(this._plotTitle, title);
        shape.labels.forEach((label, i) => {
            for (const [list, key] of [[plot._temps, "temp"], [plot._rains, "rain"], [plot._hours, "hour"]]) {
                setText(list[i], label ? label[key] : " ");
                list[i]._left = Math.round((i + 0.5) * slot - list[i].get_preferred_width(-1)[1] / 2);
            }
        });
        this._placeHours(shape);
    }

    // 依曲线目前的形状摆放数字
    _placeHours(shape) {
        const plot = this._plot, { label, small, bars, gap } = plot._sizes;
        plot._shape = shape;
        for (let i = 0; i < HOURS / SLOT; i++) {
            const temp = shape.temps[i * SLOT];
            plot._temps[i].set_position(plot._temps[i]._left, Math.round(temp === undefined ? 0 : this._pointY(plot, shape, i * SLOT) - label - gap));
            plot._rains[i].set_position(plot._rains[i]._left, Math.round(plot._base - bars * shape.rains[i] - small - gap / 2));
            plot._hours[i].set_position(plot._hours[i]._left, Math.round(plot._base + gap * 1.5));
        }
        plot._area.queue_repaint();
    }

    _pointY(plot, shape, i) {
        return plot._low - (plot._low - plot._high) * shape.temps[i];
    }

    _drawPlot(cr, plot, shape) {
        const { width, slot, bars, radius } = plot._sizes;
        const set = (color, alpha = 1) => {
            const [, c] = Clutter.Color.from_string(color);
            cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, alpha);
        };
        // 降雨机率：底线上的横条，上面两角是圆的
        const barWidth = Math.round(slot * 0.5);
        set(RAIN);
        shape.rains.forEach((rain, i) => {
            const height = bars * rain, r = Math.min(radius, height), x = Math.round((i + 0.5) * slot - barWidth / 2), y = plot._base - height;
            if (height < 1) return;
            cr.moveTo(x, plot._base);
            cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
            cr.arc(x + barWidth - r, y + r, r, 1.5 * Math.PI, 2 * Math.PI);
            cr.lineTo(x + barWidth, plot._base);
            cr.closePath();
            cr.fill();
        });
        cr.setLineWidth(1);
        set(LINE);
        cr.moveTo(0, plot._base + 0.5);
        cr.lineTo(width, plot._base + 0.5);
        cr.stroke();

        // 最后一个点会超出右边，所以少画一个
        const points = shape.temps.slice(0, HOURS - 1).map((_, i) => [this._pointX(plot, i), this._pointY(plot, shape, i)]);
        if (points.length < 2) return;
        cr.setLineWidth(plot._stroke);
        cr.setLineJoin(1);
        cr.setLineCap(1);
        set(HEAT);
        points.forEach(([x, y]) => cr.lineTo(x, y));
        cr.stroke();
        points.forEach(([x, y], i) => {
            if (i % SLOT) return;
            cr.arc(x, y, plot._stroke * 1.6, 0, 2 * Math.PI);
            cr.fill();
        });
    }

    // 点某一天，曲线变形成那天的样子；再点一次回到接下来 24 小时
    _pickDay(date) {
        const from = this._plot._shape;
        this._stopMorph();
        this._day = this._day === date ? null : date;
        for (const [, column] of this._columns) column._paint();
        this._showFacts();
        const to = this._shape();
        this._showHours(to);
        if (!Main.animations_enabled || from.temps.length !== to.temps.length) return;
        const mix = (a, b, t) => b.map((value, i) => a[i] + (value - a[i]) * t);
        this._placeHours({ ...to, temps: from.temps, rains: from.rains });
        const morph = this._morph = new Clutter.Timeline({ duration: MOVE });
        morph.set_progress_mode(Clutter.AnimationMode.EASE_IN_OUT_CUBIC);
        morph.connect("new-frame", () => {
            const t = morph.get_progress();
            this._placeHours({ ...to, temps: mix(from.temps, to.temps, t), rains: mix(from.rains, to.rains, t) });
        });
        morph.connect("completed", () => {
            this._stopMorph();
            this._placeHours(to);
        });
        this._keepDrawing(true);
        morph.start();
    }

    // 放大时让键盘输入到组件。不锁住画面，点别的视窗键盘就跟着过去
    _grabKeys() {
        if (Main.modalCount) return;
        if (!this._hasKeys()) {
            this._typingWindow = global.display.focus_window;
            global.set_stage_input_mode(Cinnamon.StageInputMode.FOCUSED);
        }
        this.actor.grab_key_focus();
    }

    _hasKeys() {
        return global.stage_input_mode === Cinnamon.StageInputMode.FOCUSED && global.stage.get_key_focus() === this.actor;
    }

    // 还给放大前正在打字的视窗
    _releaseKeys() {
        const window = this._typingWindow;
        this._typingWindow = null;
        if (!this._hasKeys()) return;
        global.stage.set_key_focus(null);
        global.set_stage_input_mode(Cinnamon.StageInputMode.NORMAL);
        if (window && window.get_compositor_private() && !window.minimized && window.showing_on_its_workspace() &&
            window.located_on_workspace(global.workspace_manager.get_active_workspace()))
            window.focus(global.get_current_time());
    }

    // 放大页用左右键换天：接下来 24 小时、第一天、第二天…
    _onKey(event) {
        const step = { [Clutter.KEY_Left]: -1, [Clutter.KEY_KP_Left]: -1, [Clutter.KEY_Right]: 1, [Clutter.KEY_KP_Right]: 1 }[event.get_key_symbol()];
        if (!step || !this._expanded) return Clutter.EVENT_PROPAGATE;
        const dates = [null, ...this._columns.map(([date]) => date)];
        const next = dates.indexOf(this._day) + step, now = event.get_time();
        if (!this._timeline && this._plot && next >= 0 && next < dates.length && now - this._lastKey >= KEY_REPEAT) {
            this._lastKey = now;
            this._pickDay(dates[next] === null ? this._day : dates[next]);   // 再选一次同一天就是取消
        }
        return Clutter.EVENT_STOP;
    }

    _stopMorph() {
        if (!this._morph) return;
        this._morph.stop();
        this._morph = null;
        this._keepDrawing(false);
    }

    // ---- 放大与缩回 ----

    _workArea() {
        const monitor = Main.layoutManager.findMonitorForActor(this.actor);
        return global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
    }

    _keepOnScreen(width, height) {
        const area = this._workArea(), from = [this.actor.x, this.actor.y];
        // 离边缘太近就移开；本来就摆得比 MARGIN 更靠边的话，那一边维持原样
        const fit = (start, length, size, now) =>
            Math.max(Math.min(now, start + MARGIN), Math.min(now, start + length - MARGIN - Math.round(size)));
        const to = [fit(area.x, area.width, width, from[0]), fit(area.y, area.height, height, from[1])];
        if (to[0] === from[0] && to[1] === from[1]) return;
        this.actor.set_position(...to);
        this._home = { from, to };
    }

    _isAtHomeShift() {
        return !!this._home && this.actor.x === this._home.to[0] && this.actor.y === this._home.to[1];
    }

    // 放大期间被拖走的话就留在新位置
    _goHome() {
        if (this._isAtHomeShift()) this.actor.set_position(...this._home.from);
        this._home = null;
    }

    // 放大后的 [宽, 高]：小卡片等比例放大，再加上日月资料
    _largeSize() {
        if (this._expanded && this._detailSize) return this._detailSize;
        const [width, height] = this._small;
        return [Math.round(width * DETAIL_WIDE), height + this._u(FACTS * this.scale / ZOOM)]
            .map(length => Math.round(length * this._expandedZoom));
    }

    _expand() {
        this._detailSize = null;
        const area = this._workArea();
        this._expandedZoom = 1;
        const [width, height] = this._largeSize();
        this._expandedZoom = Math.min(ZOOM, (area.width - 2 * MARGIN) / width, (area.height - 2 * MARGIN) / height);
        this._expanded = true;
        this._grabKeys();
        this._detail.show();        // 要先显示，内容的高度才量得准
        this._buildDetail();
        const [x, y] = [this.actor.x, this.actor.y];
        this._keepOnScreen(...this._largeSize());
        this.actor.get_parent().set_child_above_sibling(this.actor, null);
        const scale = 1 / this._expandedZoom;
        this._animate(this._frame, this._detail, [scale, x - this.actor.x, y - this.actor.y], [1, 0, 0], () => {
            this._frame.hide();
        });
    }

    _collapse() {
        this._stopMorph();
        this._releaseKeys();
        this._frame.show();
        const [homeX, homeY] = this._isAtHomeShift() ? this._home.from : [this.actor.x, this.actor.y];
        const scale = 1 / this._expandedZoom;
        this._animate(this._detail, this._frame, [1, 0, 0], [scale, homeX - this.actor.x, homeY - this.actor.y], () => this._finishCollapse());
    }

    _finishCollapse() {
        this._stopMotion();
        this._stopMorph();
        this._releaseKeys();
        this._expanded = false;
        this._detailSize = null;
        this._day = null;
        this._columns = [];
        this._plot = null;
        this._factLabels = null;
        this._detail.hide();
        this._detail.destroy_all_children();
        this._backdrop.hide();
        this._frame.show();
        this._frame.set_scale(1, 1);
        this.actor.remove_all_transitions();
        this.actor.set({ scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0 });
        this._stack.set_size(...this._small);
        this._goHome();
    }

    // from 和 to 是整张卡片的 [缩放, 水平位移, 垂直位移]，相对于放大后的大小和位置
    _animate(oldPage, newPage, from, to, done) {
        const actor = this.actor, opening = newPage === this._detail;
        // 小卡片跟着放大，这样一开始和缩回的最后都和原本的画面完全重叠
        this._frame.set_scale(this._expandedZoom, this._expandedZoom);
        // 小卡片可以半透明，放大后不行，所以垫一层会淡入淡出的底色
        this._backdrop.show();
        // 放大页比小卡片的比例高，底色的高度要从小卡片的开始长
        const short = this._small[1] * this._expandedZoom / this._largeSize()[1];
        this._backdrop.set({ opacity: opening ? 0 : 255, scale_y: opening ? short : 1 });
        this._ease(this._backdrop, { opacity: opening ? 255 : 0, scale_y: opening ? 1 : short });
        this._move(oldPage, newPage);
        const card = ([scale, x, y]) => ({ scale_x: scale, scale_y: scale, translation_x: x, translation_y: y });
        actor.set(card(from));
        this._ease(actor, card(to));
        this._timeline = new Clutter.Timeline({ duration: Main.animations_enabled ? MOVE + STAGGER + 20 : 1 });
        this._timeline.connect("completed", () => {
            if (this._removed) return;
            this._stopMotion();
            this._frame.set_scale(1, 1);
            actor.remove_all_transitions();
            actor.set(card([1, 0, 0]));
            done();
            if (this._dirty) this._refresh();
            Main.layoutManager.updateChrome();      // 可点击的范围要跟着更新
        });
        this._keepDrawing(true);
        this._timeline.start();
    }

    _stopMotion() {
        if (!this._timeline) return;
        this._timeline.stop();
        this._timeline = null;
        this._keepDrawing(false);
    }

    // 和 Cinnamon 内建的动画一样，播放期间请它持续更新画面
    _keepDrawing(on) {
        if (on) {
            Meta.disable_unredirect_for_display(global.display);
            global.begin_work();
        } else {
            Meta.enable_unredirect_for_display(global.display);
            global.end_work();
        }
    }

    _ease(actor, props, delay = 0, duration = MOVE, mode = Clutter.AnimationMode.EASE_IN_OUT_CUBIC) {
        actor.save_easing_state();
        actor.set_easing_duration(Main.animations_enabled ? duration : 0);
        actor.set_easing_delay(delay);
        actor.set_easing_mode(mode);
        actor.set(props);
        actor.restore_easing_state();
    }

    // 标记两页之间相对应的元件：key 相同的会从旧位置移到新位置。
    // kind：text 文字、box 方块或图
    _tag(actor, kind, key) {
        actor._motion = { kind, key };
        return actor;
    }

    // 页面上所有会动的元件，和它们现在的位置（以 _stack 为准）
    _parts(page) {
        const parts = [];
        const walk = actor => {
            const isText = actor instanceof St.Label;
            if (!actor._motion && !isText) {
                actor.get_children().forEach(walk);
                return;
            }
            const { kind, key } = actor._motion || { kind: "text", key: null };
            const { x1, y1, x2, y2 } = actor.get_allocation_box(), width = x2 - x1, height = y2 - y1;
            if (!width || !height) return;
            const corner = (x, y) => actor.apply_relative_transform_to_point(this._stack, new Graphene.Point3D({ x, y, z: 0 }));
            const a = corner(0, 0), b = corner(width, height);
            const part = { actor, kind, key, width, height, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
            if (isText) part.font = actor.get_theme_node().get_font().get_size() * part.h / height;
            parts.push(part);
        };
        walk(page);
        return parts;
    }

    // 让新页的元件从旧页相对应的位置出发
    _move(oldPage, newPage) {
        this._stack.get_allocation_box();       // 先排好版才有位置
        const before = this._parts(oldPage), after = this._parts(newPage);
        const byKey = {}, matched = new Set();
        for (const part of before) if (part.key) byKey[part.key] = part;
        const bottom = Math.max(1, ...after.map(part => part.y + part.h));
        const rest = { translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1 };

        for (const part of after) {
            const { actor, kind } = part, unit = part.h / part.height;      // 小卡片本身有放大，位移要换算
            const from = byKey[part.key], wave = STAGGER * Math.min(1, part.y / bottom);
            const opacity = actor._faint ? 60 : 255;        // 还没有资料时的图示
            if (from) {
                matched.add(from);
                actor.opacity = opacity;
                if (kind === "text") {
                    // 文字以字级算比例，以左边和垂直中心对齐
                    const scale = from.font / part.font;
                    actor.set({
                        scale_x: scale, scale_y: scale,
                        translation_x: (from.x - part.x) / unit,
                        translation_y: (from.y + from.h / 2 - part.y - part.h * scale / 2) / unit,
                    });
                } else {
                    actor.set({
                        scale_x: from.w / part.w, scale_y: from.h / part.h,
                        translation_x: (from.x - part.x) / unit, translation_y: (from.y - part.y) / unit,
                    });
                }
                this._ease(actor, rest);
            } else {
                actor.set({ ...rest, translation_y: 30 / unit, opacity: 0 });
                this._ease(actor, { ...rest, opacity }, wave, MOVE, Clutter.AnimationMode.EASE_OUT_CUBIC);
            }
        }
        for (const part of before) {
            if (matched.has(part)) part.actor.opacity = 0;
            else this._ease(part.actor, { opacity: 0 }, 0, MOVE / 2);
        }
    }
}

function main(metadata, deskletId) {
    return new WeatherDesklet(metadata, deskletId);
}
