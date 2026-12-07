import os
import signal
import subprocess
import sys
import time
import unittest
from pathlib import Path

MODULE = Path(__file__).resolve().parents[1] / 'sushua_markitdown'

class PdfParentLifetimeTest(unittest.TestCase):
    @unittest.skipUnless(os.name == 'posix', 'POSIX fork lifecycle')
    def test_pool_worker_exits_when_conversion_parent_is_killed(self):
        code = '''
import os,sys,time
sys.path.insert(0,sys.argv[1])
from convert import create_pdf_worker_pool
def wait_for_parent():
 print(os.getpid(),flush=True)
 time.sleep(60)
with create_pdf_worker_pool(1) as pool:
 pool.submit(wait_for_parent).result()
'''
        parent = subprocess.Popen([sys.executable, '-c', code, str(MODULE)], stdout=subprocess.PIPE, text=True)
        worker = None
        def alive(pid):
            p = subprocess.run(['ps', '-p', str(pid), '-o', 'stat='], capture_output=True, text=True)
            return p.returncode == 0 and not p.stdout.strip().startswith('Z')
        try:
            line = parent.stdout.readline().strip()
            self.assertTrue(line.isdigit(), 'pool must start a worker')
            worker = int(line)
            self.assertTrue(alive(worker))
            parent.kill()
            parent.wait(timeout=5)
            deadline = time.monotonic() + 5
            while alive(worker) and time.monotonic() < deadline:
                time.sleep(.1)
            self.assertFalse(alive(worker), 'worker must not outlive its conversion parent')
        finally:
            if parent.poll() is None:
                parent.kill()
                parent.wait(timeout=5)
            if worker and alive(worker):
                os.kill(worker, signal.SIGKILL)
            parent.stdout.close()

if __name__ == '__main__':
    unittest.main()
