# Third-party notices

noet's own code is Apache-2.0 (see [LICENSE](LICENSE)). These parts of the repository are other people's
work, shipped under their own licences.

## Files shipped in this repository

| File | Component | Version | Licence | Copyright |
|---|---|---|---|---|
| `source-app/react.production.min.js` | React | 18.3.1 | MIT | Facebook, Inc. and its affiliates |
| `source-app/react-dom.production.min.js` | ReactDOM (includes Scheduler) | 18.3.1 | MIT | Facebook, Inc. and its affiliates |
| `source-app/supabase-js.min.js` | supabase-js and its libraries | 2.115.0 | MIT | Supabase |
| `source-app/supabase-js.min.js` | Phoenix JavaScript client (inside supabase-js) | | MIT | Chris McCord |
| `source-app/pdf.min.js`, `source-app/pdf.worker.min.js` | pdf.js (`pdfjs-dist` legacy build, `.mjs` renamed to `.js`) | 6.5.438 | Apache-2.0 | Mozilla Foundation and pdf.js contributors |
| inside pdf.js | core-js polyfills | 3.51.0 | MIT | Denis Pushkarev, CoreJS Company |
| `source-app/jszip.min.js` | JSZip (used under its MIT option) | 3.10.1 | MIT | Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso |
| `source-app/docx-preview.min.js` | docx-preview | 0.3.5 | Apache-2.0 | Volodymyr Baydalka |
| `source-app/xlsx.full.min.js` | SheetJS Community Edition | 0.18.5 | Apache-2.0 | SheetJS LLC |
| `source-app/pptx-preview.umd.min.js` | pptx-preview | 1.0.7 | ISC | pptx-preview authors |
| inside pptx-preview | Apache ECharts | 5 | Apache-2.0 | The Apache Software Foundation |
| inside pptx-preview | d3 code (inside ECharts) | | BSD-3-Clause | Mike Bostock |
| inside pptx-preview | ZRender | 5 | BSD-3-Clause | Baidu Inc. |
| inside pptx-preview | lodash | 4 | MIT | OpenJS Foundation and other contributors |
| inside pptx-preview | uuid | 10 | MIT | Robert Kieffer and other contributors |
| inside pptx-preview | tslib | 2 | 0BSD | Microsoft Corporation |
| inside pptx-preview | JSZip (MIT option) | 3 | MIT | Stuart Knightley and others |
| `source-app/noet-report-kit.min.js` | libsodium.js (`libsodium-wrappers`, `libsodium`; includes libsodium) | 0.8 | ISC | Frank Denis and contributors |
| `source-app/noet-qr-make.js` | qrcode-generator | 1.4.4 | MIT | Kazuhiko Arase |
| `source-app/noet-qr-read.js` | jsQR | 1.4.0 | Apache-2.0 | jsQR authors |
| `source-app/noet-devsync-engine.js`, `docker/vendor/devsync/` | devsync (sync engine and relay) | see `vendor/devsync/VERSION` | Apache-2.0 | solar.io |
| `source-app/nunito-latin-*.woff2` | Nunito font | | SIL OFL 1.1 | see `source-app/OFL-Nunito.txt` |

Some colour themes use the [Catppuccin](https://github.com/catppuccin/catppuccin) palettes
(MIT, Copyright Catppuccin).

"QR Code" is a registered trademark of DENSO WAVE INCORPORATED.

The desktop app (Rust crates, Tauri), the iPhone app (Capacitor and its plugins) and the MCP program
(npm packages) download their dependencies when you build them; those are not copied into this repository.
Their licences are recorded in the lockfiles' packages.

The Apache License 2.0 text is in [LICENSE](LICENSE).

## MIT License

Applies to the components marked MIT above, each with the copyright line given there.

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction, including
> without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the
> following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial
> portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
> LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO
> EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
> IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
> THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## BSD 3-Clause License

Applies to ZRender (Copyright (c) 2017, Baidu Inc.) and the d3 code (Copyright 2010-2016 Mike Bostock).

> Redistribution and use in source and binary forms, with or without modification, are permitted provided
> that the following conditions are met:
>
> 1. Redistributions of source code must retain the above copyright notice, this list of conditions and
>    the following disclaimer.
> 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and
>    the following disclaimer in the documentation and/or other materials provided with the distribution.
> 3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or
>    promote products derived from this software without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED
> WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A
> PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
> ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
> LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
> INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR
> TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF
> ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## ISC License

Applies to pptx-preview.

> Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is
> hereby granted, provided that the above copyright notice and this permission notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE
> INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE
> FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
> LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
> ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
