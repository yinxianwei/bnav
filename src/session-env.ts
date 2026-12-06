const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--session' && argv[i + 1]) {
    process.env.BNAV_SESSION = argv[i + 1];
    break;
  }
  if (argv[i].startsWith('--session=')) {
    process.env.BNAV_SESSION = argv[i].slice('--session='.length);
    break;
  }
}
