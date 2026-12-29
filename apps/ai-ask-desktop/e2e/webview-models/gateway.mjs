import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'

// 只使用固定提交的无状态响应解析和 OpenAI 输出模块，不加载浏览器管理或凭据代码。
const commit = '769399b720f2826038d91df4cb6b5236735c220c'
const hashes = {
  'LICENSE': 'e4919f4e9a6dcec7884704630e69829c6d9bd55c9e6a7d5f31a95f6043232668',
  'src/openai/sse.ts': 'abed1ad9c77d13aa6bd701dcb2ca7988f6eb55ac089b47c7fa8ba1be6ed70d8b',
  'src/providers/deepseek/stream.ts': 'fc177820200d03c7952b9e2cee5d2b60a163ce711116a3e5cb8961b17c0675f4',
  'src/providers/qwen-cn/stream.ts': 'e2da8e83a5d26affe3f8fa70e88d1eacf6d87414813bb7ecb0028e2ef94bc856',
  'src/providers/doubao/stream.ts': '6afe0ba6e0eb987bdc511c7f49c584f98dd019648dfd3e823ab03ddb18d1a5de',
}

export async function loadGateway(cache) {
  const sources = {}
  for (const [path, digest] of Object.entries(hashes)) {
    const file = resolve(cache, path)
    let source = await readFile(file, 'utf8').catch(() => null)
    if (!source) {
      const result = await fetch(`https://raw.githubusercontent.com/andeya/token-free-gateway/${commit}/${path}`)
      if (!result.ok)
        throw new Error(`Failed to fetch pinned gateway module: ${path}`)
      source = await result.text()
    }
    source = source.replaceAll('\r\n', '\n')
    if (createHash('sha256').update(source).digest('hex') !== digest)
      throw new Error(`Unexpected gateway module: ${path}`)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, source)
    sources[path] = source
  }
  const parser = (id, name) => {
    const { outputText } = ts.transpileModule(sources[`src/providers/${id}/stream.ts`], {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    })
    return `((exports)=>{${outputText}\nreturn exports.${name}})({})`
  }
  return {
    deepseek: parser('deepseek', 'parseDeepSeekStream'),
    qianwen: parser('qwen-cn', 'parseQwenCnStream'),
    doubao: parser('doubao', 'parseDoubaoStream'),
  }
}
