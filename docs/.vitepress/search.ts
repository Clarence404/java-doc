// 本地搜索的中文分词：构建索引和浏览器里查询用的是同一个函数
// MiniSearch 默认按空格和标点切词，一整句中文会被当成一个词；这里用 Intl.Segmenter 按词切，英文单词照常保留
// 注意：VitePress 会把配置里的函数按源码文本传到浏览器再还原，函数不能引用外部变量（分词器在函数内创建并缓存到全局）
export function tokenize(text: string): string[] {
    const g = globalThis as any;
    if (g.__jdSegmenter === undefined) {
        g.__jdSegmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter('zh', {granularity: 'word'}) : null;
    }
    const segmenter = g.__jdSegmenter;
    if (!segmenter) return text.split(/[\s\p{P}]+/u).filter(Boolean);
    const out: string[] = [];
    for (const {segment, isWordLike} of segmenter.segment(text)) {
        if (isWordLike) out.push(segment);
    }
    return out;
}

// 默认搜索参数：中文词短，模糊匹配只给较长的词开，避免两个字的词被模糊成一堆无关结果
export const searchOptions = {
    prefix: true,
    fuzzy: (term: string) => (term.length > 3 ? 0.2 : false),
    boost: {title: 4, text: 2, titles: 1},
};
