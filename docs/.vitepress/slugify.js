// 标题锚点规则：与 VitePress（@mdit-vue/shared）生成标题 id 的算法一致，站内 #锚点 链接依赖它
// 构建配置里生成题单、本篇相关面试题时用它算锚点，不能和渲染出来的 id 不一样
export const slugify = (str) => str.normalize('NFKD')
    .replace(/[\u0300-\u036F]/g, '')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/[\s~`!@#$%^&*()\-_+=[\]{}|\\;:"'“”‘’<>,.?/]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^(\d)/, '_$1')
    .toLowerCase();

// 标题的纯文本：去掉行内代码反引号、加粗、链接、HTML 标签等 Markdown 标记，和渲染后标题的文字一致
// 行内代码里的内容原样保留（如 `List<User>` 里的尖括号不是 HTML 标签），只处理代码之外的部分
export const plainHeading = (s) => s
    .split(/(`[^`]*`)/)
    .map((part) => (part.startsWith('`') && part.endsWith('`') && part.length > 1
        ? part.slice(1, -1)
        : part
            .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/<[^>]+>/g, '')
            .replace(/\*\*([^*]+)\*\*/g, '$1')
            .replace(/(^|[^*])\*([^*]+)\*/g, '$1$2')))
    .join('')
    .trim();
