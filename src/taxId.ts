/** Why a typed CPF or CNPJ cannot be sent: nothing typed, a wrong digit count, or wrong check digits. */
export type TaxIdProblem = 'missing' | 'length' | 'check_digit'

export function taxIdDigits(value: string): string {
  return value.replace(/\D/g, '')
}

/** The check digit of the mod-11 rule both documents use: the weights are read right to left. */
function mod11(digits: string, weight: (fromRight: number) => number): number {
  let sum = 0
  for (let index = 0; index < digits.length; index++) {
    sum += Number(digits[digits.length - 1 - index]) * weight(index)
  }
  const rest = sum % 11
  return rest < 2 ? 0 : 11 - rest
}

function cpfValid(digits: string): boolean {
  if (/^(\d)\1{10}$/.test(digits)) return false
  const first = mod11(digits.slice(0, 9), (fromRight) => fromRight + 2)
  const second = mod11(digits.slice(0, 10), (fromRight) => fromRight + 2)
  return digits[9] === String(first) && digits[10] === String(second)
}

function cnpjValid(digits: string): boolean {
  if (/^(\d)\1{13}$/.test(digits)) return false
  // Weights 2 to 9, then 2 again, from the right.
  const first = mod11(digits.slice(0, 12), (fromRight) => (fromRight % 8) + 2)
  const second = mod11(digits.slice(0, 13), (fromRight) => (fromRight % 8) + 2)
  return digits[12] === String(first) && digits[13] === String(second)
}

/**
 * What stops a typed CPF (11 digits) or CNPJ (14) from being sent, or null. Dots, dashes and spaces
 * are ignored. A typo almost always breaks the check digits, so the form catches it in the field
 * instead of after the payment provider refuses it.
 */
export function taxIdProblem(value: string): TaxIdProblem | null {
  const digits = taxIdDigits(value)
  if (!digits) return 'missing'
  if (digits.length === 11) return cpfValid(digits) ? null : 'check_digit'
  if (digits.length === 14) return cnpjValid(digits) ? null : 'check_digit'
  return 'length'
}
