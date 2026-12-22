// 站点配置（VitePress）：导航、侧边栏、总览页导航表、题单、学习路线、本篇相关面试题、首页统计，全部由 site.js 与文章生成
// 新增文章只需新建 .md（frontmatter description + # 标题），这里不用改；开发服务器下新增文件需重启才进侧边栏
import {defineConfig, type Plugin} from 'vitepress';
import fs from 'node:fs';
import path from 'node:path';
import {GROUPS, REDIRECTS, ROUTES, SUMMARY, overviewLink} from './site.js';
import {computeHomeStats} from './homeStats.js';
import {plainHeading, slugify} from './slugify.js';
import {searchOptions, tokenize} from './search';

const BASE = '/java-doc/';
const docsRoot = path.resolve(__dirname, '..');

// ============================================================
// 读文章：标题、description、二三级标题（去掉代码块后解析），带缓存
// ============================================================
type Heading = {level: number; title: string; slug: string};
type PageInfo = {title: string; description: string; headings: Heading[]; content: string};
const PAGE_CACHE = new Map<string, PageInfo>();

function readFrontmatter(content: string) {
    const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const fm: Record<string, string> = {};
    if (!m) return fm;
    for (const line of m[1].split(/\r?\n/)) {
        const kv = line.match(/^(\w+):\s*(.*)$/);
        if (kv) fm[kv[1]] = kv[2].replace(/^(['"])(.*)\1$/, '$2').trim();
    }
    return fm;
}

// rel：相对 docs 的路径，不带 .md，如 messaging/2_kafka
function readPage(rel: string): PageInfo | null {
    if (PAGE_CACHE.has(rel)) return PAGE_CACHE.get(rel)!;
    const file = path.join(docsRoot, `${rel}.md`);
    if (!fs.existsSync(file)) return null;
    const content = fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '');
    const fm = readFrontmatter(content);
    const body = content.replace(/^---[\s\S]*?---/, '').replace(/^(```|~~~)[\s\S]*?^\1/gm, '');
    const headings: Heading[] = [];
    for (const m of body.matchAll(/^(#{1,3}) (.+)$/gm)) {
        const title = plainHeading(m[2]);
        headings.push({level: m[1].length, title, slug: slugify(title)});
    }
    const title = fm.title ?? headings.find(h => h.level === 1)?.title ?? rel;
    const info = {title, description: fm.description ?? '', headings, content};
    PAGE_CACHE.set(rel, info);
    return info;
}

// ============================================================
// 侧边栏：条目文字取第一个 # 标题，顺序取文件名数字前缀（0_overview 最前、99_interview 最后）
//   site.js 中模块的 sidebar 只写每组起始编号 from；登记了 subdirs 的模块每个子目录自动成为一个分组
//   组内条目以所在分组名开头时自动去掉该前缀（MySQL 组 → 「索引」），H1 本身保持完整
// ============================================================
const fileNum = (name: string) => parseInt(name.match(/^(\d+)/)?.[1] ?? '0');
const byFileOrder = (a: string, b: string) => {
    const oa = a.startsWith('0_overview') ? -1 : fileNum(a), ob = b.startsWith('0_overview') ? -1 : fileNum(b);
    // 编号相同时按文件名排序，较短的在前（如 5_spring 在 5_spring_boot 之前）
    return oa - ob || a.replace(/\.md$/, '').localeCompare(b.replace(/\.md$/, ''));
};
const dirOf = (name: string) => path.resolve(docsRoot, name);

type Item = {text: string; link?: string; items?: Item[]; collapsed?: boolean};

function itemsFromDir(dirPath: string, stripSuffix?: string): Item[] {
    if (!fs.existsSync(dirPath)) {
        console.warn(`[sidebar] 目录不存在：${dirPath}`);
        return [];
    }
    return fs.readdirSync(dirPath).filter(f => f.endsWith('.md') && f !== 'index.md').sort(byFileOrder).map(file => {
        const rel = path.relative(docsRoot, path.join(dirPath, file)).replace(/\\/g, '/').replace(/\.md$/, '');
        const page = readPage(rel)!;
        const heading = page.headings.find(h => h.level === 1)?.title ?? file;
        const text = stripSuffix && heading.endsWith(stripSuffix) ? heading.slice(0, -stripSuffix.length).trim() : heading;
        return {text, link: `/${rel}`};
    });
}

// 按起始编号分组：0_overview 与 90 号以后（附录、99 题单）不分组；不写 text 的分组表示从该编号起恢复平铺
function groupItems(items: Item[], groups: {text?: string; from: number}[]): Item[] {
    const result: Item[] = [];
    const emitted = new Map<object, Item>();
    for (const item of items) {
        const n = fileNum(item.link!.split('/').pop()!);
        const isOverview = item.link!.endsWith('/0_overview') && n === 0;
        const group = isOverview || n >= 90 ? null : groups.filter(g => n >= g.from).at(-1);
        if (!group || !group.text) {
            result.push(item);
            continue;
        }
        if (!emitted.has(group)) {
            const node: Item = {text: group.text, collapsed: true, items: []};
            emitted.set(group, node);
            result.push(node);
        }
        emitted.get(group)!.items!.push(item);
    }
    return result;
}

const subdirConf = (conf: any) => (typeof conf === 'string' ? {title: conf} : conf);

// 子目录模块：根目录文章 → 各子目录分组（按目录编号）→ 99 号题单
function subdirSidebar(dir: string, subdirs: Record<string, any>): Item[] {
    const root = itemsFromDir(dirOf(dir));
    const head = root.filter(i => fileNum(i.link!.split('/').pop()!) < 99);
    const tail = root.filter(i => fileNum(i.link!.split('/').pop()!) >= 99);
    const subs = Object.keys(subdirs).filter(s => fs.existsSync(path.join(dirOf(dir), s))).sort(byFileOrder);
    const groups = subs.map(sub => {
        const conf = subdirConf(subdirs[sub]);
        const items = itemsFromDir(path.join(dirOf(dir), sub));
        return {text: conf.title, collapsed: true, items: conf.sidebar ? groupItems(items, conf.sidebar) : items};
    });
    return [...head, ...groups, ...tail];
}

// 恰好等于某个模块名的条目不去前缀（例如分组叫「分布式」，组里的「分布式基础」保持原样）
const MODULE_NAMES = new Set(GROUPS.flatMap((g: any) => g.modules.map((m: any) => m.name)));
function stripGroupPrefix(items: Item[], ancestors: string[] = []): Item[] {
    return items.map(item => {
        if (item.items) return {...item, items: stripGroupPrefix(item.items, [...ancestors, item.text])};
        if (MODULE_NAMES.has(item.text)) return item;
        let text = item.text;
        for (const g of ancestors) {
            if (text.startsWith(g)) {
                const rest = text.slice(g.length).replace(/^[\s·\-—:：]+/, '');
                if (rest) text = rest;
            }
        }
        return {...item, text};
    });
}

const sidebarOf = (m: any): Item[] => {
    if (m.subdirs) return stripGroupPrefix(subdirSidebar(m.dir, m.subdirs));
    const items = itemsFromDir(dirOf(m.dir), m.stripSuffix);
    return stripGroupPrefix(m.sidebar ? groupItems(items, m.sidebar) : items);
};

const ALL_MODULES: any[] = [SUMMARY, ...GROUPS.flatMap((g: any) => g.modules)];
const SIDEBAR = Object.fromEntries(ALL_MODULES.map(m => [`/${m.dir}/`, sidebarOf(m)]));

// ============================================================
// 顶部导航：面试题解 + 8 个下拉；研发效能与运维保障并成「工程运维」，物联网 / AI 应用 / 数据计算并成「专题」（菜单里按原分组分段）
// 菜单名与分组的对应关系在这里维护；site.js 新增分组时要在 MENUS 里放进某个菜单，否则会告警
// ============================================================
const groupByName: Record<string, any> = Object.fromEntries(GROUPS.map((g: any) => [g.name, g]));
const moduleLinks = (name: string) => groupByName[name].modules.map((m: any) => ({text: m.nav ?? m.name, link: overviewLink(m.dir)}));
const MENUS: [string, string[]][] = [
    ['基础体系', ['基础体系']],
    ['框架生态', ['框架生态']],
    ['数据存储', ['数据存储']],
    ['分布式', ['分布式']],
    ['架构设计', ['架构设计']],
    ['三高架构', ['三高架构']],
    ['工程运维', ['研发效能', '运维保障']],
    ['专题', ['物联网', 'AI 应用', '数据计算']],
];
const unmenued = GROUPS.map((g: any) => g.name).filter((n: string) => !MENUS.some(([, names]) => names.includes(n)));
if (unmenued.length) console.warn(`[nav] 这些分组没有放进顶部菜单（config.mts 的 MENUS）：${unmenued.join('、')}`);
const nav = [
    {text: SUMMARY.name, link: overviewLink(SUMMARY.dir)},
    ...MENUS.map(([text, names]) => {
        const found = names.filter(n => groupByName[n]);
        return {text, items: found.length === 1 ? moduleLinks(found[0]) : found.map(n => ({text: n, items: moduleLinks(n)}))};
    }),
];

// ============================================================
// 给组件的数据（经 Vite 虚拟模块 virtual:site-data/* 提供，见下方 siteDataPlugin）
// ============================================================

// 总览页导航表 / 首页：与侧边栏同一棵树（children 形式），叶子带 description；答案页带「对应题目清单」
const ANSWER_LISTS: Record<string, {text: string; link: string}[]> = {};
for (const m of GROUPS.flatMap((g: any) => g.modules)) {
    for (const stem of m.interview ?? []) {
        (ANSWER_LISTS[`/${SUMMARY.dir}/${stem}`] ??= []).push({text: m.name, link: `/${m.dir}/99_interview`});
    }
}
const withDesc = (items: Item[]): any[] => items.map(i => (i.items
    ? {text: i.text, children: withDesc(i.items)}
    : {text: i.text, link: i.link, description: readPage(i.link!.slice(1))?.description ?? '', ...(ANSWER_LISTS[i.link!] ? {lists: ANSWER_LISTS[i.link!]} : {})}));
const MODULE_NAV = Object.fromEntries(ALL_MODULES.map(m => [m.dir, withDesc(SIDEBAR[`/${m.dir}/`])]));

// 构建时提示缺 description 的文章（总览页导航表会空一格）
const lacksDesc = (i: Item): string[] => (i.items
    ? i.items.flatMap(lacksDesc)
    : !i.link!.endsWith('/0_overview') && !readPage(i.link!.slice(1))?.description ? [i.link!] : []);
const missingDesc = Object.values(SIDEBAR).flat().flatMap(lacksDesc);
if (missingDesc.length) console.warn(`[module-nav] ${missingDesc.length} 篇文章缺少 frontmatter description：\n  ${missingDesc.join('\n  ')}`);

// 答案页（interview/*.md，不含 0_ 总览与 9x 附录）的分组与题目，以及每题的「一句话」（题单自测模式按需加载）
const INTERVIEW: Record<string, any> = {};
const ANSWERS: Record<string, Record<string, string>> = {};
const answerFiles = fs.readdirSync(dirOf(SUMMARY.dir)).filter(f => /^\d+_.+\.md$/.test(f) && !/^(0_|9\d_)/.test(f));
for (const file of answerFiles) {
    const key = file.replace(/\.md$/, '');
    const rel = `${SUMMARY.dir}/${key}`;
    const page = readPage(rel)!;
    const groups: any[] = [];
    for (const h of page.headings) {
        if (h.level === 2) groups.push({title: h.title, slug: h.slug, questions: []});
        else if (h.level === 3 && groups.length) groups.at(-1).questions.push({title: h.title, slug: h.slug});
    }
    INTERVIEW[key] = {title: page.title, path: `/${rel}`, groups};
    const slugs = groups.flatMap(g => g.questions.map((q: any) => q.slug));
    const sections = page.content.split(/^### /m).slice(1);
    if (sections.length !== slugs.length) {
        console.warn(`[interview] ${rel}：### 小节数 ${sections.length} 与题目数 ${slugs.length} 不一致，自测模式与相关面试题跳过该页`);
        continue;
    }
    ANSWERS[key] = Object.fromEntries(slugs.map((slug, i) => [slug, sections[i].match(/^\*\*一句话\*\*[：:]\s*(.+)$/m)?.[1].trim() ?? '']));
}

// 本篇相关面试题：从答案页每道题的「→ 详见」链接反推被引用的文章；同一题链到同一篇多个小节只算一次，按小节在文中的先后排序
const RELATED: Record<string, any[]> = {};
function sectionsOf(rel: string) {
    const out: Record<string, [string, number]> = {};
    let h2 = '';
    readPage(rel)?.headings.filter(h => h.level >= 2).forEach((h, i) => {
        if (h.level === 2) h2 = h.title;
        out[h.slug] = [h2, i];
    });
    return out;
}
for (const key of Object.keys(ANSWERS)) {
    const rel = `${SUMMARY.dir}/${key}`;
    const page = readPage(rel)!;
    const answerName = page.title.replace(/面试题解答$/, '').trim();
    const questions = INTERVIEW[key].groups.flatMap((g: any) => g.questions);
    const blocks = page.content.split(/^### /m).slice(1);
    questions.forEach((q: any, qi: number) => {
        const m = q.title.match(/^Q?(\d+)[：:]\s*(.*)$/);
        const seen = new Set<string>();
        for (const line of blocks[qi].split('\n').filter((l: string) => l.startsWith('→ 详见'))) {
            for (const [, href, anchor] of line.matchAll(/\]\(([^)#\s]+)(?:#([^)\s]+))?\)/g)) {
                if (/^https?:/.test(href)) continue;
                const target = (href.startsWith('/') ? href.slice(1) : path.posix.normalize(`${SUMMARY.dir}/${href}`)).replace(/\.(md|html)$/, '');
                if (seen.has(target) || target.startsWith(`${SUMMARY.dir}/`) || !readPage(target)) continue;
                seen.add(target);
                // 链到整篇（无锚点）或锚点找不到的题排在最后
                const [section, order] = (anchor && sectionsOf(target)[decodeURIComponent(anchor)]) || ['', 1e6];
                (RELATED[target] ??= []).push({
                    page: key, answer: answerName, no: m ? m[1] : '', text: m ? m[2] : q.title,
                    slug: q.slug, link: `/${rel}#${q.slug}`, section, order,
                });
            }
        }
    });
}
Object.values(RELATED).forEach(list => list.sort((a, b) => a.order - b.order));

// 学习路线（site.js 的 ROUTES）：文章路径换成标题、简介与链接；路径不存在时告警
const missingRoutes: string[] = [];
const ROUTES_DATA = ROUTES.map((r: any) => ({
    ...r,
    stages: r.stages.map((s: any) => ({
        ...s,
        items: s.items.map((item: string) => {
            const p = readPage(item);
            if (!p) missingRoutes.push(item);
            return {path: item, link: `/${item}`, title: p?.title ?? item, description: p?.description ?? ''};
        }),
    })),
}));
if (missingRoutes.length) console.warn(`[routes] site.js 的 ROUTES 引用了不存在的文章：${missingRoutes.join('、')}`);

// 虚拟模块：组件里 import data from 'virtual:site-data/module-nav' 这样取数据；interview-answers 只在题单切到自测模式时动态加载
const VIRTUAL: Record<string, () => unknown> = {
    'module-nav': () => MODULE_NAV,
    'interview-data': () => INTERVIEW,
    'interview-answers': () => ANSWERS,
    'routes-data': () => ROUTES_DATA,
    'home-stats': () => computeHomeStats(docsRoot),
};
const siteDataPlugin = (): Plugin => ({
    name: 'site-data',
    resolveId: id => (id.startsWith('virtual:site-data/') ? `\0${id}` : undefined),
    load(id) {
        if (!id.startsWith('\0virtual:site-data/')) return;
        const name = id.slice('\0virtual:site-data/'.length);
        if (!VIRTUAL[name]) throw new Error(`未知的站点数据模块：${name}`);
        return `export default ${JSON.stringify(VIRTUAL[name]())};`;
    },
});

// 旧地址跳转（site.js 的 REDIRECTS）：构建结束后为每个旧路径写一个跳转页，保留 #锚点
function writeRedirects(outDir: string) {
    for (const [from, to] of Object.entries(REDIRECTS as Record<string, string>)) {
        const target = `${BASE}${to.replace(/^\//, '')}`;
        const file = path.join(outDir, `${from.replace(/^\//, '')}.html`);
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>页面已搬家</title>`
            + `<meta http-equiv="refresh" content="0; url=${target}">`
            + `<link rel="canonical" href="${target}">`
            + `<script>location.replace(${JSON.stringify(target)} + location.hash)</script>`
            + `<p>页面已搬家：<a href="${target}">${target}</a></p>\n`);
    }
}

// 本篇相关面试题在 transformPageData 里按页面写入 frontmatter，只随该页加载
export default defineConfig({
    base: BASE,
    lang: 'zh-CN',
    title: 'Java Doc',
    description: '实践是检验真理的唯一标准',
    cleanUrls: true,
    // head 里的路径不会自动加 base，必须写成带 /java-doc/ 的绝对路径
    head: [
        ['link', {rel: 'icon', href: `${BASE}favicon.ico`, sizes: 'any'}],
        ['link', {rel: 'icon', type: 'image/png', href: `${BASE}favicon.png`}],
        ['link', {rel: 'apple-touch-icon', href: `${BASE}apple-touch-icon.png`}],
    ],
    markdown: {
        lineNumbers: true,
        container: {tipLabel: '提示', warningLabel: '注意', dangerLabel: '警告', infoLabel: '信息', detailsLabel: '详情'},
        config(md) {
            // 行内代码加 v-pre：`{{ .Values.x }}`、`${{ github.x }}` 这类模板语法原样显示，不被 Vue 当成插值（代码块 VitePress 已自动处理）
            const render = md.renderer.rules.code_inline!;
            md.renderer.rules.code_inline = (tokens, idx, opts, env, self) => {
                tokens[idx].attrSet('v-pre', '');
                return render(tokens, idx, opts, env, self);
            };
        },
    },
    transformPageData(pageData) {
        const related = RELATED[pageData.relativePath.replace(/\\/g, '/').replace(/\.md$/, '')];
        if (related) pageData.frontmatter.relatedQuestions = related;
    },
    buildEnd(siteConfig) {
        writeRedirects(siteConfig.outDir);
    },
    vite: {
        plugins: [siteDataPlugin()],
        // 1000 端口被占用时直接报错退出，不悄悄换端口：避免旧的开发服务器进程还在、浏览器看到的是旧页面
        server: {port: 1000, strictPort: true},
        // 本地搜索索引是单个大文件（全站约 12MB，gzip 后约 3.4MB），只在第一次打开搜索时加载，阈值按它放宽
        build: {chunkSizeWarningLimit: 16384},
        css: {preprocessorOptions: {scss: {api: 'modern-compiler'}}},
    },
    themeConfig: {
        logo: '/images/logo.png',
        nav,
        sidebar: SIDEBAR,
        outline: {level: [2, 3], label: '此页内容'},
        docFooter: {prev: '上一篇', next: '下一篇'},
        darkModeSwitchLabel: '外观',
        lightModeSwitchTitle: '切换到浅色',
        darkModeSwitchTitle: '切换到深色',
        sidebarMenuLabel: '目录',
        returnToTopLabel: '回到顶部',
        notFound: {title: '页面不存在', quote: '这一页可能改名或搬家了，从首页或搜索重新找一下。', linkText: '回到首页'},
        search: {
            provider: 'local',
            options: {
                // 中文分词（search.ts）：VitePress 把函数源码一并传到浏览器，建索引和查询用的是同一套分词
                miniSearch: {options: {tokenize}, searchOptions},
                // 只给正文建索引：代码块里的标识符分词后会让索引膨胀数倍（全站约 14MB），且很少有人按代码搜
                _render(src, env, md) {
                    return md.render(src.replace(/^(```|~~~)[\s\S]*?^\1/gm, ''), env);
                },
                translations: {
                    button: {buttonText: '搜索', buttonAriaLabel: '搜索'},
                    modal: {
                        displayDetails: '显示详细列表', resetButtonTitle: '清除', backButtonTitle: '关闭', noResultsText: '没有找到',
                        footer: {selectText: '选择', navigateText: '切换', closeText: '关闭'},
                    },
                },
            },
        },
    },
});
