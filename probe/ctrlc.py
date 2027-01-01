# Opens "npm run dev" in a console of its own, sends a real Ctrl+C, and shows what ends.
import ctypes, subprocess, sys, time, urllib.request, os
k = ctypes.windll.kernel32
env = dict(os.environ, PORT='4567')
log = open('ctrlc.log', 'w+b')
p = subprocess.Popen('npm run dev', cwd=sys.argv[1], env=env, shell=True, stdin=subprocess.PIPE, stdout=log, stderr=log, creationflags=subprocess.CREATE_NEW_CONSOLE)
for i in range(100):
    try:
        urllib.request.urlopen('http://localhost:4567/docs/'); break
    except Exception: time.sleep(.3)
else: print('never ready')
k.FreeConsole(); print('attach', k.AttachConsole(p.pid))
k.SetConsoleCtrlHandler(None, True)
print('sent', k.GenerateConsoleCtrlEvent(0, 0)); t = time.time()
try: p.stdin.write(b'Y\r\n'); p.stdin.close()
except Exception as e: print(e)
try: print('exit', p.wait(20), round(time.time()-t, 1), 's')
except Exception as e: print('STILL RUNNING', e)
time.sleep(1)
try: urllib.request.urlopen('http://localhost:4567/docs/', timeout=3); print('SERVER STILL ANSWERS')
except Exception as e: print('server gone', e)
log.flush(); print(open('ctrlc.log', encoding='utf8', errors='replace').read())
