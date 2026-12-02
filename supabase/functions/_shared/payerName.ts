/**
 * The name the payer of a PIX Automático gives, judged by the document beside it. No dependencies:
 * the form of the site (src/components/WooviPixCheckout.tsx) and woovi-checkout ask these same
 * functions, so the two never disagree.
 */

/** A CNPJ has 14 digits and a CPF 11: with a CNPJ the payer is a company. Punctuation is ignored. */
export function payerIsCompany(taxId: string): boolean {
  return taxId.replace(/\D/g, '').length === 14
}

/**
 * A person (CPF, or a document that is not a CNPJ) gives the full name: two words or more, each
 * with a letter. One letter, one word, or a word beside loose digits or punctuation is not a name
 * an authorization can be registered with. A company (CNPJ) gives its registered name, which is
 * often one word ("Natura"): 3 characters or more with a letter among them ("123" is no name), and
 * no second word is asked.
 */
export function payerNameComplete(name: string, taxId = ''): boolean {
  const typed = name.trim()
  if (payerIsCompany(taxId)) return [...typed].length >= 3 && /\p{L}/u.test(typed)
  return typed.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length >= 2
}
