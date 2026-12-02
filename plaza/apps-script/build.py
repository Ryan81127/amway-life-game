#!/usr/bin/env python3
"""把私人後台需要的 admin.css、avatar.js、admin-ui.js 內建進 Code.gs（後台不再從 GitHub 載入程式）。
改了這三個檔案任何一個之後，執行：python3 plaza/apps-script/build.py"""
import json, os
here = os.path.dirname(os.path.abspath(__file__)); root = os.path.dirname(here)
MARK = '/* ===== 以下由 build.py 自動產生'
src = open(os.path.join(here, 'Code.gs'), encoding='utf-8').read()
head = src[:src.index(MARK)]
read = lambda f: open(os.path.join(root, f), encoding='utf-8').read()
assets = {'css': read('admin.css'), 'avatar': read('avatar.js'), 'ui': read('admin-ui.js')}
out = head + MARK + '（來源：admin.css、avatar.js、admin-ui.js），請勿手動修改 ===== */\nconst ADMIN_ASSETS = ' + json.dumps(assets, ensure_ascii=False) + ';\n'
open(os.path.join(here, 'Code.gs'), 'w', encoding='utf-8').write(out)
print('Code.gs updated,', len(out), 'chars')
