const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
export const maxMarkdownBytes = 128 * 1024 * 1024;
export function safeFilename(value) { return String(value).replace(/[\r\n\x00-\x1f"\\/]/g,'-').slice(0,180); }
export function validateUpload(value) {
 if (!value || typeof value.filename !== 'string' || !/\.md$/i.test(value.filename) || value.filename.length>180) throw new Error('请选择一个 .md 文件');
 if (!Number.isSafeInteger(value.size) || value.size<1 || value.size>maxMarkdownBytes) throw new Error('Markdown 文件须为 1 字节至 128 MB');
 if (!['articles','about'].includes(value.target)) throw new Error('上传类型无效');
 if (value.id && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.id)) throw new Error('文章标识无效');
 return { filename:safeFilename(value.filename), size:value.size, target:value.target, id:value.id || null };
}
export function validatePublish(value) {
 if (!value || !new RegExp('^'+uuid+'/content\\.md$').test(value.path)) throw new Error('上传路径无效');
 return {...validateUpload(value), path:value.path, expectedVersion:value.expectedVersion ?? null};
}
