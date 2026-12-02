import { describe, expect, it } from 'vitest'
import { taxIdDigits, taxIdProblem } from '../src/taxId'

describe('taxIdProblem', () => {
  it.each([
    '123.456.789-09', '12345678909', '529.982.247-25', '111.444.777-35', '000.000.001-91',
    '11.222.333/0001-81', '11222333000181', '00.000.000/0001-91', '45.723.174/0001-10',
  ])('accepts %s', (value) => {
    expect(taxIdProblem(value)).toBeNull()
  })

  it.each([
    ['', 'missing'],
    ['  ', 'missing'],
    ['abc', 'missing'],
    ['1234567890', 'length'],
    ['123456789012', 'length'],
    ['1122233300018', 'length'],
    ['112223330001811', 'length'],
    // One digit off, as a typo leaves it.
    ['123.456.789-08', 'check_digit'],
    ['123.456.789-19', 'check_digit'],
    ['123.456.780-09', 'check_digit'],
    ['11.222.333/0001-80', 'check_digit'],
    ['11.222.333/0001-91', 'check_digit'],
    ['11.222.334/0001-81', 'check_digit'],
    // A repeated digit passes the arithmetic and is no document.
    ['111.111.111-11', 'check_digit'],
    ['000.000.000-00', 'check_digit'],
    ['00.000.000/0000-00', 'check_digit'],
  ])('refuses "%s" as %s', (value, reason) => {
    expect(taxIdProblem(value)).toBe(reason)
  })

  it('catches each single-digit typo of a sample CPF and of a sample CNPJ', () => {
    for (const document of ['52998224725', '11222333000181']) {
      for (let index = 0; index < document.length; index++) {
        for (let digit = 0; digit <= 9; digit++) {
          if (String(digit) === document[index]) continue
          const typo = document.slice(0, index) + digit + document.slice(index + 1)
          expect(taxIdProblem(typo), typo).toBe('check_digit')
        }
      }
    }
  })

  it('reads only the digits', () => {
    expect(taxIdDigits(' 123.456.789-09 ')).toBe('12345678909')
    expect(taxIdDigits('11.222.333/0001-81')).toBe('11222333000181')
  })
})
