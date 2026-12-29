import { describe, expect, it } from 'vitest'
import { inlineSvg, withoutSvg } from '@shared/svg'

/** Every way of writing one that Chromium 153 draws was tried there first. */
describe('an SVG written into a message', () => {
  it('is known as a picture\'s address, however it is written', () => {
    for (const address of ['data:image/svg+xml,<svg/>', 'DATA:IMAGE/SVG+XML;base64,AAAA', ' \n data:   image/svg+xml,<svg/>', 'da\tta:image/s\nvg+xml,<svg/>', 'data://image/svg+xml,<svg/>', 'data:/\n/a@image:80/svg+xml,<svg/>'])
      expect(inlineSvg(address), address).toBe(true)
    for (const address of ['data:image/png;base64,AAAA', 'data:image/gif;base64,data//image/svg', 'https://cdn.example/a.svg', 'https://cdn.example/?data:image/svg+xml,', 'cid:logo', ''])
      expect(inlineSvg(address), address).toBe(false)
  })

  it('is taken out of a style, and the rest of the style kept', () => {
    expect(withoutSvg('color:red;background:url("data:image/svg+xml,<svg/>") no-repeat')).toBe('color:red;background:url("data:x+xml,<svg/>") no-repeat')
    for (const css of ['p{background:image-set("Data: image/svg+xml,<svg/>" 1x)}', 'p{filter:url(data://image/svg+xml,a#f)}']) expect(withoutSvg(css), css).not.toMatch(/data:\s*(?:image\/svg|\/\/)/i)
    for (const css of ['p{background:url(data:image/png;base64,AAAA)}', '.data:hover .svg-icon{color:red}', '.a\\:b{content:"\\201c"}', 'p{background:url(https://cdn.example/a.svg)}']) expect(withoutSvg(css), css).toBe(css)
  })

  it('takes the whole style with it when it is hidden behind escapes', () => {
    for (const css of ['p{background:url("\\64 ata:image/\\73 vg+xml,<svg/>")}', 'p{background:url("data:image/s\\\nvg+xml,<svg/>")}', 'p{background:url(d\\061ta:\\image/svg+xml,a)}', 'p{background:url("data:image/\\000073\r\nvg+xml,a")}'])
      expect(withoutSvg(css), css).toBe('')
  })

  it('is looked for in one pass, however a style is written', () => {
    const started = Date.now()
    for (const piece of ['data:', 'data: ', '\\', '\\64 ', '\\\n', ' ', 'data:image/svg']) withoutSvg(piece.repeat(200_000))
    inlineSvg('data:' + ' '.repeat(2_000_000) + ',')
    expect(Date.now() - started).toBeLessThan(2000)
  })
})
