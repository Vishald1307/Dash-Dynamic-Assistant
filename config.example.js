// Your own settings. Copy this file to private/config.js (git ignores that folder) and change what you need.
// Every key is optional. A prompt saved as private/prompts/<name>.md replaces the one in prompts/.
const path = require('path'), os = require('os');
module.exports = {
  email: 'you@example.com', // Chrome profile that Asana opens in, and git author for the standup
  repoRoots: [path.join(os.homedir(), 'Desktop')], // folders scanned two levels deep for your git repos
  sites: { 'my app': 'https://app.example.com' }, // extra names for "open ..."
  names: ['My App'], // extra words the voice should recognise
  layers: { 'my-web': 'Frontend', 'my-api': 'API' }, // repo name: label shown on its pull requests
  // The Local stack map on the Work tab. Folders are relative to the first repoRoot; ports are the keys.
  stack: {
    services: ({ node }) => ({
      27017: { db: 'start-mongo.sh' }, // a script in <first repoRoot>/_local
      4000: { ...node('my-api', ['server.js'], { PORT: '4000' }), needs: [27017] },
      3000: node('my-web', ['server.js'], { PORT: '3000' }),
    }),
    nodes: { 3000: ['Web', 0, 1, true], 4000: ['API', 1, 1], 27017: ['MongoDB', 2, 1] }, // port: [name, column 0 to 2, row 0 to 2, has a page]
    edges: [[3000, 4000], [4000, 27017]],
  },
};
