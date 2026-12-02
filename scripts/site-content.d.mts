// Types of scripts/site-content.mjs for vite.site-content.ts (tsc -b checks the Vite config).
export interface SitePage {
  slug: string
  title: string
  description: string
  h1: string
  html: string
}

export const SITE_ORIGIN: string
export const SITE_PAGE_SLUGS: string[]
export const GUIDE_LINKS: { href: string; label: string }[]
export const SITE_LINKS: { href: string; label: string }[]
export const SITE_NAV_PAGES: string[]
export const SITE_NAV_START: string
export const SITE_NAV_END: string
export const SITEMAP_START: string
export const SITEMAP_END: string
export const HOME_STATIC_PATH: string
export function sitePages(base?: string): SitePage[]
export function siteNavBlock(insideFooter: boolean): string
export function withSiteNav(html: string): string
export function withoutSiteNav(html: string): string
export function sitemapBlock(slugs: string[]): string
export function withSitemapBlock(xml: string, slugs: string[]): string
export function homeStaticModule(base?: string): string
export function siteContentFiles(base?: string): [string, string][]
export function syncSiteContent(options?: { write?: boolean; base?: string }): string[]
