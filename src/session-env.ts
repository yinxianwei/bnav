const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--session' && argv[i + 1]) {
    process.env.BNAV_SESSION = argv[i + 1];
    i++;
    continue;
  }
  if (argv[i].startsWith('--session=')) {
    process.env.BNAV_SESSION = argv[i].slice('--session='.length);
    continue;
  }
  if (argv[i] === '--headed') {
    process.env.BNAV_HEADLESS = 'false';
  }
}
