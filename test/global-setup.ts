import { execFileSync } from 'node:child_process'

/**
 * Builds the plugin once per run: the suites boot Strapi on `dist/strapi-server.js`, as a host
 * that installed the package would. The one difference is an inline source map, which coverage needs
 * to count what runs in the bundle on `server/src/`.
 */
export default function setup(): void {
  execFileSync('npm', ['run', 'build', '--silent', '--', '--sourcemap'], { stdio: 'inherit' })
}
