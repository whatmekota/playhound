import type { Plugin } from 'vite'

/**
 * Finds the breaks that make a browser drop the rest of a stylesheet rather
 * than one declaration: a `{` inside a declaration block, a `(` or `[` left
 * open at the end of a declaration, a stray `}`, an unclosed block or string.
 *
 * 2.4.1 shipped with `grid-column-start:1-{;}` from the attributify extractor
 * (see uno.config.ts): every utility after it was gone and the app came out
 * unstyled, though the build and the tests passed.
 *
 * It is a scanner for minified build output, not a full parser: it doesn't
 * know CSS nesting, which our built CSS doesn't use.
 */
export function cssBreaks(css: string): string[] {
  // At-rules whose block holds rules; any other at-rule block (font-face,
  // property, page) and every style rule hold declarations.
  const RULE_BLOCKS = /^@(?:-webkit-)?(?:media|supports|layer|container|scope|starting-style|document|keyframes)\b/i
  const problems: string[] = []
  const blocks: ('rules' | 'decls')[] = []
  let open = 0 // ( and [ open in the current prelude or declaration
  let start = 0 // where the current prelude or declaration began
  const at = (i: number) => `${css.slice(Math.max(0, i - 60), i)}⟦${css[i] ?? 'end'}⟧${css.slice(i + 1, i + 40)}`
  const report = (i: number, what: string) => {
    if (problems.length < 20)
      problems.push(`${what} at ${i}: ${at(i)}`)
  }

  for (let i = 0; i < css.length; i++) {
    const c = css[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      if (end < 0) {
        report(i, 'unclosed comment')
        break
      }
      i = end + 1
      continue
    }
    if (c === '"' || c === '\'') {
      let j = i + 1
      while (j < css.length && css[j] !== c && css[j] !== '\n') j += css[j] === '\\' ? 2 : 1
      if (css[j] !== c) {
        report(i, 'unclosed string')
        break
      }
      i = j
      continue
    }
    // An unquoted url() is one token: a ; or ( in a data: URL is fine there.
    if (c === '(' && /url$/i.test(css.slice(Math.max(0, i - 3), i)) && !/^\s*["']/.test(css.slice(i + 1, i + 8))) {
      const end = css.indexOf(')', i)
      if (end < 0) {
        report(i, 'unclosed url(')
        break
      }
      i = end
      continue
    }
    if (c === '(' || c === '[') {
      open++
      continue
    }
    if (c === ')' || c === ']') {
      open = Math.max(0, open - 1)
      continue
    }
    if (c === '{' || c === '}' || c === ';') {
      if (open > 0) {
        report(i, 'a ( or [ left open')
        open = 0
      }
      if (c === '{') {
        if (blocks.at(-1) === 'decls')
          report(i, 'a { inside a declaration block')
        const prelude = css.slice(start, i).trim()
        blocks.push(prelude.startsWith('@') && RULE_BLOCKS.test(prelude) ? 'rules' : 'decls')
      }
      else if (c === '}') {
        if (!blocks.length)
          report(i, 'a } with no block open')
        else
          blocks.pop()
      }
      start = i + 1
    }
  }
  if (blocks.length)
    report(css.length, `${blocks.length} block(s) left open`)
  return problems
}

/**
 * Fails the build when an emitted stylesheet has one of those breaks. It runs
 * on the final files, after UnoCSS has filled in its utilities.
 */
export function cssCheck(): Plugin {
  return {
    name: 'ph:css-check',
    apply: 'build',
    enforce: 'post',
    writeBundle(_, bundle) {
      const bad: string[] = []
      for (const file of Object.values(bundle)) {
        if (file.type !== 'asset' || !file.fileName.endsWith('.css'))
          continue
        const css = typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source)
        for (const p of cssBreaks(css))
          bad.push(`${file.fileName}: ${p}`)
      }
      if (bad.length)
        this.error(`A stylesheet would lose rules in the browser:\n${bad.join('\n')}`)
    },
  }
}
