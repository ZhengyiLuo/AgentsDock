"""Private diagnostic branch; no simulator, account data or API key is needed."""
import json,os,sys
from pathlib import Path
from importlib import util
spec=util.spec_from_file_location('fixture',Path(__file__).with_name('ios-real-server-fixture.py'));f=util.module_from_spec(spec);spec.loader.exec_module(f)
context=f.hosted_context(os.environ); assert os.environ['GITHUB_REF']=='refs/heads/release/ios-auth-bootstrap-199'
private=f.private_root(os.environ,context['target']);assert not private.exists()
try:
 result=f.start_fixture(context,os.environ); assert result['ready'] is True; print('Authenticated and wrong/missing-token health probes passed')
except Exception:
 print('The isolated bootstrap failed. See the safe phase and source line output.'); sys.exit(1)
finally:
 if (private/'fixture-receipt.json').is_file():
  receipt=f.read_json(private/'fixture-receipt.json'); assert all(receipt.get(k)==v for k,v in context.items());
  if 'pid' in receipt: print('owned bootstrap cleanup:', f.stop_process(receipt))
 log=private/'server.log'
 if log.is_file() and log.stat().st_size < 200000:
  for s in log.read_text(errors='replace').splitlines():
   if s.startswith('BOOTSTRAP_DEBUG ') and s.split(' ',1)[1] in {'watchdog-ready','owner-different','owner-unreadable','before-import','imported-uvicorn','imported-application','uvicorn-run'}:print(s)
   if s.startswith('BOOTSTRAP_ERROR '):
    a=json.loads(s.split(' ',1)[1]);assert a[0] in {'PermissionError','FileNotFoundError','ValueError','ImportError','ModuleNotFoundError','RuntimeError','OSError','KeyError','AssertionError','other'};print('safe exception category',a[0]);
    for name,line in a[1]:
     if name in {'ios-real-server-fixture.py','agent_server.py','pathlib.py','subprocess.py','pydantic_core.py','fastapi.py','socket.py','runpy.py','pathlib/_local.py','dependency'} and isinstance(line,int):print(name,line)
