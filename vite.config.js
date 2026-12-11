import { readFile } from 'node:fs/promises';
import { build, defineConfig } from 'vite';

// The standalone player as one file: src/player.html with the bundled
// src/player.js and its styles inlined. The app fetches it as player.html and
// adds a project to it (exportPlayer in src/dashboard.js).
async function playerHtml() {
  const [{ output }] = [].concat(
    await build({
      configFile: false,
      logLevel: 'error',
      build: {
        write: false,
        cssCodeSplit: false,
        rollupOptions: { input: 'src/player.js', output: { format: 'iife' } },
      },
    })
  );
  const js = output.find((file) => file.type === 'chunk').code;
  const css = output.find((file) => file.fileName.endsWith('.css')).source;
  const html = await readFile('src/player.html', 'utf8');
  return html
    .replace('/*player-css*/', () => css)
    .replace('/*player-js*/', () => js.replace(/<\/script/gi, '<\\/script'));
}

export default defineConfig({
  plugins: [
    {
      name: 'player-html',
      configureServer(server) {
        server.middlewares.use('/player.html', async (req, res, next) => {
          try {
            const html = await playerHtml();
            res.setHeader('Content-Type', 'text/html');
            res.end(html);
          } catch (error) {
            next(error);
          }
        });
      },
      async generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'player.html', source: await playerHtml() });
      },
    },
  ],
});
