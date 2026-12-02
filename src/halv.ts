type HalvCreative = {
  id: string
  src: string
  width: number
  height: number
}

export function pickHalvCreative(
  size: { width: number; height: number } | null,
  isMobile: boolean,
  lang: 'pt' | 'en' | 'es',
  wide = false,
): HalvCreative {
  const creativeLang = lang === 'pt' ? 'pt' : 'en'
  const variant = 'c3'
  const tone = 'warm'

  if (wide) {
    const id = `1040x544-${creativeLang}-${variant}-${tone}`
    return {
      id,
      src: `/halv/halv-${id}.jpg`,
      width: 1040,
      height: 544,
    }
  }

  let creativeSize: '728x90' | '320x100' | '970x250' | '600x600'
  let width: number
  let height: number

  if (size?.width === 728 && size.height === 90) {
    creativeSize = '728x90'
    width = 728
    height = 90
  } else if (size?.width === 320 && size.height === 100) {
    creativeSize = '320x100'
    width = 320
    height = 100
  } else if (size?.width === 300 && size.height === 250) {
    creativeSize = '600x600'
    width = 300
    height = 250
  } else if (isMobile) {
    creativeSize = '320x100'
    width = 320
    height = 100
  } else {
    creativeSize = '970x250'
    width = 970
    height = 250
  }

  const extension = creativeSize === '970x250' || creativeSize === '600x600' ? 'jpg' : 'png'
  const id = `${creativeSize}-${creativeLang}-${variant}-${tone}`
  return {
    id,
    src: `/halv/halv-${id}.${extension}`,
    width,
    height,
  }
}
