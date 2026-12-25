import { describe, expect, it } from 'vitest'
import { CODE_ALPHABET, CODE_LENGTH, parseCode, showCode } from './protocol'

describe('invite codes', () => {
  const code = CODE_ALPHABET.slice(0, CODE_LENGTH)
  it('are shown in groups of four and read back however they are pasted', () => {
    expect(showCode(code)).toBe('2345-6789-ABCD-EFGH')
    for (const t of [showCode(code), code.toLowerCase(), `  ${showCode(code)}\n`, showCode(code).replaceAll('-', ' ')]) expect(parseCode(t)).toBe(code)
  })
  it('of the wrong length or with letters that are never used are refused', () => {
    expect(parseCode(code.slice(1))).toBeNull()
    expect(parseCode(`${code}2`)).toBeNull()
    expect(parseCode(`0${code.slice(1)}`)).toBeNull()
  })
})
