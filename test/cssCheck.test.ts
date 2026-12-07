import { describe, expect, it } from 'vitest'
import { cssBreaks } from '../build/cssCheck'

describe('cssBreaks', () => {
  it('passes ordinary minified output', () => {
    const css = [
      ':root,[data-theme=dark]{--bg:#08080a;--font:"Geist",sans-serif}',
      '@layer base,utilities;',
      '@font-face{font-family:Geist;src:url(/assets/geist.woff2) format("woff2")}',
      '@property --x{syntax:"*";inherits:false}',
      '.w-\\[5px\\]{width:5px}.grid-cols-\\[1fr_auto_1fr\\]{grid-template-columns:1fr auto 1fr}',
      '.i-x{--svg:url("data:image/svg+xml;utf8,<svg>{}</svg>");mask:var(--svg)}',
      '.bg-dot{background:url(data:image/png;base64,iVBOR==)}',
      '@media (max-width:760px){.a:is(.b,[c="}"]){color:red}}',
      '@supports (display:grid){@media print{.p{display:none}}}',
      '@keyframes spin{0%{transform:rotate(0)}to{transform:rotate(1turn)}}',
      '.content-\\[\\"\\{\\"\\]{content:"{"}',
    ].join('')
    expect(cssBreaks(css)).toEqual([])
  })

  it('catches what 2.4.1 shipped: a { inside a declaration', () => {
    const css = '.row-start-2{grid-row-start:2}[col-start-1~="{"]{grid-column-start:1-{;}.flex{display:flex}'
    const problems = cssBreaks(css)
    expect(problems.length).toBeGreaterThan(0)
    expect(problems[0]).toMatch(/a \{ inside a declaration block/)
  })

  it('catches a ( left open in a declaration', () => {
    expect(cssBreaks('[a~="x("]{grid-column-start:1-_createElementVNode(;}.flex{display:flex}')[0])
      .toMatch(/a \( or \[ left open/)
  })

  it('catches stray and unclosed blocks', () => {
    expect(cssBreaks('.a{color:red}}.b{color:blue}')[0]).toMatch(/no block open/)
    expect(cssBreaks('@media print{.a{color:red}')[0]).toMatch(/left open/)
    expect(cssBreaks('.a{content:"x}')[0]).toMatch(/unclosed string/)
  })
})
