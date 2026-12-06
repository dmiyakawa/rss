// 本文の無害化(N3)。api/lib/sanitize.php を CLI の PHP で直接呼ぶ
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const LIB = resolve(import.meta.dirname, '../../api/lib/sanitize.php')

function sanitize(html: string, base = 'https://example.com/dir/page.html'): string {
  const code = `require ${JSON.stringify(LIB)}; $in = json_decode(stream_get_contents(STDIN), true); echo sanitize_html($in[0], $in[1]);`
  return execFileSync('php', ['-r', code], { input: JSON.stringify([html, base]), encoding: 'utf8' })
}

describe('無害化', () => {
  const dangerous: [string, string][] = [
    ['script 要素', '<p>a</p><script>alert(1)</script>'],
    ['イベント属性', '<img src="x.png" onerror="alert(1)"><p onclick="alert(1)">a</p>'],
    ['javascript: の URL', '<a href="javascript:alert(1)">x</a>'],
    ['空白や制御文字を挟んだ javascript:', '<a href=" jav&#x09;ascript:alert(1)">x</a><a href="java\u0000script:alert(1)">y</a>'],
    ['大文字の JavaScript:', '<a href="JaVaScRiPt:alert(1)">x</a>'],
    ['data: の URL', '<a href="data:text/html,<script>alert(1)</script>">x</a><img src="data:image/svg+xml,<svg onload=alert(1)>">'],
    ['vbscript:', '<a href="vbscript:msgbox(1)">x</a>'],
    ['SVG の中のスクリプト', '<svg><script>alert(1)</script><a href="javascript:alert(1)"><text>x</text></a></svg>'],
    ['SVG の onload', '<svg onload="alert(1)"></svg>'],
    ['MathML', '<math><mtext><img src=x onerror=alert(1)></mtext></math>'],
    ['iframe', '<iframe src="https://evil.example/"></iframe>'],
    ['object と embed', '<object data="x.swf"></object><embed src="x.swf">'],
    ['form', '<form action="https://evil.example/"><input name="p"><button>送信</button></form>'],
    ['style 要素と属性', '<style>body{display:none}</style><p style="background:url(javascript:alert(1))">a</p>'],
    ['meta の転送', '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">'],
    ['base 要素', '<base href="javascript:alert(1)//">'],
    ['link 要素', '<link rel="stylesheet" href="https://evil.example/x.css">'],
    ['閉じていない属性の手口', '<img src="x" alt="a"onerror="alert(1)">'],
    ['コメントでの分断', '<scr<!-- -->ipt>alert(1)</script>'],
    ['template の中身', '<template><img src=x onerror=alert(1)></template>'],
    ['noscript の中身', '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>'],
    ['formaction', '<button formaction="javascript:alert(1)">x</button>'],
    ['srcset', '<img src="a.png" srcset="javascript:alert(1) 1x">'],
    ['知らない要素の中のスクリプト', '<custom-tag><script>alert(1)</script><b>残る</b></custom-tag>'],
  ]
  for (const [name, html] of dangerous) {
    it(`${name}を落とす`, () => {
      const out = sanitize(html).toLowerCase()
      expect(out).not.toMatch(/<script|<iframe|<object|<embed|<form|<svg|<math|<style|<meta|<base|<link|<template|<input|<button/)
      expect(out).not.toMatch(/\son[a-z]+=/)
      expect(out).not.toMatch(/javascript:|vbscript:|data:/)
      expect(out).not.toMatch(/\sstyle=|\ssrcset=/)
    })
  }

  it('普通の本文は残し、相対 URL を解決し、リンクと画像に属性を足す', () => {
    const out = sanitize('<h2 id="x" class="c">見出し</h2><p>本文<br><a href="../other?a=1&amp;b=2#f" title="t">リンク</a></p><img src="/img.png" alt="画像" width="10"><table><tr><td colspan="2">表</td></tr></table><pre><code>code &lt;tag&gt;</code></pre>')
    expect(out).toBe(
      '<h2>見出し</h2><p>本文<br><a href="https://example.com/other?a=1&amp;b=2#f" title="t" target="_blank" rel="noopener noreferrer">リンク</a></p>' +
        '<img src="https://example.com/img.png" alt="画像" width="10" loading="lazy" referrerpolicy="no-referrer">' +
        '<table><tbody><tr><td colspan="2">表</td></tr></tbody></table><pre><code>code &lt;tag&gt;</code></pre>',
    )
  })

  it('遅延読み込みの画像は data-src を使う。src のない画像は捨てる', () => {
    expect(sanitize('<img src="data:image/gif;base64,R0lGOD" data-src="/real.jpg">')).toBe(
      '<img src="https://example.com/real.jpg" loading="lazy" referrerpolicy="no-referrer">',
    )
    expect(sanitize('<p><img alt="なし"></p>')).toBe('<p></p>')
  })

  it('mailto はリンクだけで許す。ページ内のリンクは外す', () => {
    expect(sanitize('<a href="mailto:a@example.com">m</a><img src="mailto:a@example.com"><a href="#top">t</a>')).toBe(
      '<a href="mailto:a@example.com" target="_blank" rel="noopener noreferrer">m</a><a target="_blank" rel="noopener noreferrer">t</a>',
    )
  })

  it('知らない要素は外して中身を残す', () => {
    expect(sanitize('<font color="red"><b>太字</b>と<center>中央</center></font>')).toBe('<b>太字</b>と<center>中央</center>')
  })

  it('空や UTF-8 でない入力でも落ちない', () => {
    expect(sanitize('')).toBe('')
    expect(sanitize('   ')).toBe('')
    expect(sanitize('plain text & more')).toBe('plain text &amp; more')
  })
})
