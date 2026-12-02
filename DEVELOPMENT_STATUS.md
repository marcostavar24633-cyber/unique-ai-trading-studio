# Статус разработки

Дата аудита 1 декабря 2026 года. База — коммит `e1816ba` ветки `codex/paper-trading-pipeline`.

- Терминал загружает свечи Bybit, показывает существующие индикаторы, структуру, RSI-дивергенции, скан и оценку нескольких таймфреймов.
- Подключены варианты пробоя и возврата выше EMA 20, бэктест 70/30 и walk-forward, лимиты размера позиции и просадки, виртуальный журнал с восстановлением вкладки.
- Аудит показал 14 проходящих тестов на базовом коммите. На GitHub проходит Node CI. Облачная проверка Cloudflare завершилась ошибкой, журнал сборки недоступен через GitHub. Локальный Wrangler dry run проходил.
- У публичного Worker выявлен ответ Bybit 403. Браузерный fallback проверен на публичных свечах. Для фонового сканирования стабильный серверный источник открыт как задача.
- Портфельный риск, сделки и стакан, объективная проверка новых стратегий, долговечное серверное состояние и полный аудит безопасности остаются в backlog.
- В этап B добавлена общая проверка свечей Bybit для графика, сканера, нескольких таймфреймов и исторической загрузки. Проверяются дубликаты, время и границы OHLCV. График запрашивает 301 свечу, чтобы обеспечить прогрев длинных индикаторов.
- В этап C добавлены EMA 9/100/200, SMA 20, полосы Боллинджера, Stochastic RSI, Anchored VWAP, OBV, Supertrend и Ichimoku. Панель расчётов использует закрытые свечи и показывает «—» при недостаточной истории. 21 тест прошёл локально, панель и историческая загрузка проверены в мобильном Chromium на публичных свечах.
- В этап D добавлен снимок стакана и последних сделок Bybit Spot. В интерфейсе видны спред, глубина, дисбаланс и дельта сделок с метками времени. При отказе одного источника второй остаётся доступен. Тесты разделяют расчёт глубины и обработку сделки. Стакан и сделки проверены в мобильном Chromium на публичных ответах. Полный набор Order Flow и модели Smart Money остаются в работе.
- При ревью закрытие свечи зафиксировано на момент запроса снимка. Повторный расчёт по тому же снимку использует тот же набор закрытых свечей. Итоговый локальный набор насчитывает 24 проходящих теста.
- Добавлены подтверждённые равные экстремумы и события формирования, касания и заполнения FVG. Сравнение цен точное. События нельзя пересчитать задним числом при добавлении свечей. Worker и терминал используют общую проверку закрытых свечей. Всего 30 локальных тестов, панель структуры проверена в мобильном Chromium, локальный Wrangler dry run прошёл.
- Добавлены две исследовательские стратегии, результаты проверки на BTC, ETH и SOL записаны в BACKTEST_REPORT.md. В виртуальном счёте и бэктесте действуют дневная и недельная блокировки. В терминал добавлена ручная аварийная остановка новых входов.
- В этап G добавлены метрики по журналу закрытых сделок. Проверено совпадение чистого результата с изменением капитала после ликвидации позиции. Прошли 39 тестов.
- Начато наблюдение BTCUSDT Spot 15m в отдельном процессе Linux. Виртуальный баланс при старте 10 000 USDT, стратегия пробоя, начало 1 декабря 2026 года в 15:28 UTC. Первая допустимая свеча закрывается в 15:45 UTC. Запуск второго процесса на том же файле отклонён. В отдельной проверочной сессии проверены догрузка публичных свечей и повторный запуск. Длительность и результаты основной сессии будут определяться по её контрольной точке.


## 01.12.2026 — продолжение B
Владелец разрешил использовать MASTER_PLAN.md и BACKLOG.md вместо недоступного оригинала ТЗ. Полнота исходных требований не подтверждена. Коммит 49bfa834f1f00a6b38c586347f6c5b5bd44d5830 добавляет отдельный таймаут потока свечей (90 секунд по умолчанию); acd3329598c7550a8aa706696118086bdfd9ae57 добавляет два теста имитации WS. Результат CI на момент записи: []. Живой поток и восстановление стакана не подтверждены. B открыт. Только Paper Trading, без merge в main.

## Bybit orderbook reconstruction

Added snapshot/delta reconstruction, zero-size deletion, duplicate suppression, regression rejection and fresh state per connection (3da8721, 65aaefe). Added mock WebSocket regression test (b64fd76). Non-contiguous update IDs are accepted; numeric price keys may limit precision. Live feed and reconnect acceptance remain unverified. CI query: []. Stage B remains open. No live orders or merge.


## 01.12.2026 — контрольная точка приёмки B

Проверенная база: `57d3cd1eb5d9435211e3ce1f3c21af3726c10a74`, 64 коммита в PR #1. GitHub Actions [Trading checks](https://github.com/marcostavar24633-cyber/unique-ai-trading-studio/actions/runs/46724006293) завершился успешно. Проверки включают Node test suite, синтаксис Worker и браузерного модуля. Это не заменяет живую интеграционную приёмку.

| Компонент | Реализация и доказательства | Остаток |
|---|---|---|
| WS | Независимая свежесть стакана и свечей, таймаут подписки, проверка OHLCV, восстановление snapshot/delta; тесты bybit-ws | Живой поток, фактический reconnect, гарантия непрерывности последовательности |
| Spot Order Flow | REST-свежесть, WS-стакан, ограниченная лента сделок, дельта за 60 секунд, очистка при отказе | Проверка браузера на публичном потоке и при потере сети |
| NO TRADE | live-entry-gate, allowEntry, тесты блокировки новых входов и защитных выходов | Браузерная интеграционная проверка; серверный forward runner пока не имеет эквивалентной WS-защиты |
| Linear REST | OI с ограниченной пагинацией, Funding Rate, нормализация, тесты ошибок 403/429/503, отображение в терминале | Проверка реальных схем, лимитов и периодичности API |
| Linear WS | Окно наблюдаемых ликвидаций, Long/Short, оценочный notional, тесты пустого окна и переполнения | Живая проверка подписки, восстановления, корректности отсутствия событий; протокол не предоставляет уникальный ID ликвидации |

Этап B не закрыт. Не подтверждены работа живого WS, мобильный интерфейс новых панелей, деплой Cloudflare и доступность длительного forward-процесса. Полное исходное ТЗ недоступно; рабочие критерии — MASTER_PLAN и BACKLOG. Реальные сделки, приватные торговые API и обход региональных ограничений запрещены. Merge в main не выполнен.

## 01.12.2026 — повторное подключение WS

На исходной голове f590646ade996208ba031a82077c44fa050f59fe проверка Trading checks завершена успешно. PR #1 содержал 103 коммита. Добавлен тест полного цикла переподключения на mock WebSocket (8ba6107b09b57dec39579f97b333959f9c34645b): повторная подписка, игнорирование старого сокета, сброс стакана и готовность только после свежих свечи и снимка. CI нового теста на момент записи: []. Живой WS и длительный Paper Trading не подтверждены. B остаётся открытым. Только head PR #1, без реальных ордеров и merge.

## 01.12.2026 — исправление регрессии CI

Исходная голова 7b582b35066c21a8ad5c50c1d19c33733050757d: [CI](https://github.com/marcostavar24633-cyber/unique-ai-trading-studio/actions/runs/46748922714) — 209/211 тестов прошли; два отказа market-structure.test.mjs. Тест полного reconnect на mock WS не входит в список отказов. Причина: фикстура 80 свечей при обязательном lookback=100. Коммит 37eb5f7d6918ce53873955d2a83579810bc91968 обновляет фикстуру до 100 свечей и добавляет проверку границы 99/100 и явного lookback=80, без ослабления производственного ограничения. CI исправления на момент записи: []. Локальный запуск не выполнен. Живой WS и длительный Paper Trading не подтверждены, B открыт. Только head PR #1, без merge и реальных ордеров.

## 01.12.2026 — подтверждение CI и подготовка живой проверки B

На голове 2bc75d1bf79f7a67b934f0c54bb034becc709419 [Trading checks](https://github.com/marcostavar24633-cyber/unique-ai-trading-studio/actions/runs/46753138303) прошёл: 212/212 тестов, включая полный reconnect на mock WS. Добавлен ограниченный по времени публичный интеграционный probe `scripts/bybit-ws-probe.mjs` (b4e1a85e8ba873523030e7aaf8f7d92324a787cf). Запуск Node 22+: `node scripts/bybit-ws-probe.mjs spot` и отдельно `node scripts/bybit-ws-probe.mjs linear`. Проверяет получение стакана, свечей и сделок до и после принудительного закрытия транспорта. Не подтверждает полноту ликвидаций, непрерывность последовательности или длительную сессию. Живой запуск пока не выполнен; B открыт. Без ключей, реальных ордеров и merge.

## 01.12.2026 — интеграционная проверка B через CI

На голове b29cc543fa712890faf48e5051f370ec7fd645ad [Trading checks](https://github.com/marcostavar24633-cyber/unique-ai-trading-studio/actions/runs/46764232422) завершён успешно. Локальная среда Node v22.16.0, запрос к api.bybit.com завершился curl 6 (DNS); живой WS здесь не подтверждён. Добавлен отдельный ограниченный workflow Bybit public integration для Spot и Linear, только head-ветка, read-only contents, без секретов, максимум 5 минут на job, без обязательного запуска на каждом коммите. Коммиты d2667df и aed0047. Статус запуска на момент записи: []. При региональном отказе не обходить ограничения. B открыт; длительная сессия не подтверждена. Без merge и реальных ордеров.


## 02.12.2026 — конфигурация целевой Paper-сессии

Runner `scripts/paper-forward.mjs` и модуль контрольной точки настроены на отдельную виртуальную сессию ETHUSDT Spot 5m с начальным балансом 50 USDT. Интервал 5m согласован в проверке состояния, REST-загрузке закрытых свечей, WS-подписке и расчёте отставания в `paper-status.mjs`. Тесты forward обновлены под 5-минутные свечи; CLI-тест проверяет баланс 50 USDT. GitHub Actions Trading checks для коммита `e0727b2039409d151b4c13f101d0b0f07022b3f7` прошёл: Node test suite, синтаксис Worker и браузерного entry point. Это подтверждает код и тесты, но не запуск отдельного процесса в приватном облаке, живое получение данных, 72 часа непрерывности или мобильный терминал. Существующие файлы состояния старого формата BTCUSDT 15m не переиспользовать. Только Paper Trading; реальные ордера отключены.


## 02.12.2026 — эксплуатационная документация Paper runner

Повторная проверка PR #1: открыт, mergeable; последняя подтверждённая проверка Trading checks на предыдущей голове `e123f9ff` завершилась успешно. README приведён к одному имени файла состояния `eth50.json` (включая аварийный флаг `eth50.json.halt`), чтобы пример запуска не вводил в заблуждение. Runner настроен на ETHUSDT Spot 5m / 50 USDT и блокирует новые входы при восстановлении пропущенной истории или при недостаточной свежести публичных WS-данных; защитные выходы по проверенным свечам сохраняются. На момент записи нет подтверждения фактического запуска в Cloudflare или другом приватном облаке: `wrangler.toml` описывает Worker с cron, но не развёртывание отдельного постоянного Node.js процесса с диском для контрольной точки. Поэтому отсчёт 72 часов не начат. Следующий блокер — предоставить/подключить разрешённую среду длительного исполнения с постоянным диском и проверить публичный Bybit API/WS из неё. Не запускать реальные ордера и не использовать старое состояние BTCUSDT 15m.


## 02.12.2026 — диагностика счёта и повторная проверка ревью

В `scripts/paper-status.mjs` добавлены `processedDataFreshness`, `lastProcessedBarAgeMs` и `lastClosedTrade`; CLI-тест проверяет начальное состояние до первой обработанной свечи. В README уточнено, что свежесть последней обработанной свечи не подтверждает здоровье WebSocket, а история ошибок опроса пока не включена в CLI-статус. Повторно проверены два замечания Codex Review к браузерной сессии: текущий `index.html` фиксирует `cutoff = Date.now()` до запроса, отбирает только `closedAt(..., cutoff)` и загружает 301 свечу при lookback=300; это устраняет обработку формирующейся свечи и недостаточную глубину истории, отмеченные в старом ревью. Для новой головы `52300c3` PR остаётся открытым и mergeable; подтверждённого CI-результата для последних изменений через доступный список запусков пока нет. В истории Cloudflare PR найдено неуспешное развёртывание старого коммита `0e68615` со статусом Not deployed; это не является результатом сборки последней головы. Облачный Paper runner не запущен, 72-часовой отсчёт не начат.


## 02.12.2026 — проверка свежих сделок при reconnect

На голове 6cdf86381a8921b8e5cd0a9f2a1059ff34f7c996 [Trading checks](https://github.com/marcostavar24633-cyber/unique-ai-trading-studio/actions/runs/46778573044) прошёл 212/212 тестов, включая mock reconnect. Probe усилен в 8f1016ef579ad7bfd9bb25374a9309ba4697a05b: новая лента на каждое соединение, проверка схемы и свежести publicTrade через createLiveTrades, а не только наличие темы. CI нового коммита на момент записи: []. Живой Spot/Linear и 72-часовой Paper Trading не подтверждены. B открыт. Только head, без реальных ордеров и merge.

## 02.12.2026 — проверка контрольной точки в CLI

Исходная голова c3955a6: Trading checks успешно завершён (run 46782157450), PR #1 открыт, mergeable. Исправлены два дефекта paper-status: несовместимая пара/интервал и несогласованная контрольная точка теперь отклоняются; отсутствие первой свечи при накопившемся отставании отображается как behind. Коммиты afcc0c2 и e71b174, добавлен регрессионный CLI-тест. CI исправления на момент записи: []. Доступ к отдельному облачному процессу и его постоянному диску не подтверждён; живые данные, журнал и 72 часа не подтверждены. Без merge и реальных ордеров.


## 02.12.2026 — остановка WS из callback

На голове 76907cae16de88c833d45d50880e388a0f5dc92c [Trading checks](https://github.com/marcostavar24633-cyber/unique-ai-trading-studio/actions/runs/46789310505) прошёл 213/213 тестов, включая полный mock reconnect. Исправлено планирование повторного подключения после синхронного close из onStatus (f2be94c); добавлен тест отсутствия нового подключения (69ead64). CI нового теста на момент записи: []. Живой WS и непрерывная Paper-сессия не подтверждены. B открыт. Без реальных ордеров и merge.

## 02.12.2026 — защита диагностики от будущих отметок

Исходный HEAD `49bb2c2`: PR #1 открыт, mergeable, Trading checks успешно завершён (run 46789985132). CLI теперь отклоняет будущие startedAt и время закрытия последней обработанной свечи вместо ложной свежести; добавлен регрессионный сценарий будущего startedAt. Коммиты bd4cece и 7f57df4. CI этих изменений на момент проверки: [{"id":46796947568,"status":"queued","conclusion":null}]. Доказательств отдельного облачного процесса, живых данных и 72 часов нет; доступ к постоянному диску не подтверждён. Без merge и реальных ордеров.

## 02.12.2026 — точность стакана

На голове 0c1248584fddf98ea722adceea3d39beda0192be CI run 46796970285: 214/214, mock reconnect пройден. Коммит d52ac9d заменяет числовые ключи цен точными каноническими десятичными строками; 10db734 добавляет тест различимых цен и удаления эквивалентного ключа. CI нового теста на момент записи: []. Точность последующих числовых расчётов Order Flow отдельно не подтверждена. Живой WS и 72 часа Paper Trading не подтверждены. B открыт. Без merge и реальных ордеров.

## 02.12.2026 — защита Order Flow от переполнения

CI головы 286e43e: run 46799034649 success. Коммиты 8f34e41 и fc0e864: блокировка переполнения агрегированных объёмов стакана и сделок, устойчивый расчёт спреда, регрессионный тест глубины. CI нового теста: []. Живая интеграция и длительная Paper-сессия не подтверждены; B открыт. Без merge и реальных ордеров.

## 02.12.2026 — валидация формата сделок WS

CI c0113d3 run 46799176783: 216/216, полный mock reconnect пройден. 4d9aaee и 00f5ecf отклоняют недесятичные строки цены и объёма publicTrade и добавляют регрессионный тест. CI нового теста: []. Живой WS и 72 часа Paper Trading не подтверждены. B открыт. Без merge и реальных ордеров.

## 02.12.2026 — валидация ликвидаций

CI 1c95de9 run 46799319329: 217/217, mock reconnect пройден. cb2ce43 и ce5b5bb: строгий десятичный формат ликвидаций, устранение ограничения числа аргументов при добавлении пакета, тест отклонения некорректного пакета. CI нового теста: []. Живой WS и 72 часа Paper Trading не подтверждены. B открыт. Без merge и реальных ордеров.

## 02.12.2026 — проверка времени контрольной точки в runner

Исходный HEAD ebc034f: PR #1 mergeable, Trading checks run 46800531153 success. Runner теперь отклоняет будущие startedAt и время закрытия последней свечи до обработки состояния (e56e95d); регрессионный CLI-тест проверяет отказ и неизменность файла (2fd3aa4). CI исправления на момент записи: []. Доступ к отдельному облачному процессу и постоянному диску не подтверждён; доказательств живой свежести, восстановления облачного процесса и непрерывных 72 часов нет. Без merge и реальных ордеров.

## 02.12.2026 — контроль начального капитала ETH50

Исходный HEAD 685156a: PR #1 mergeable, Trading checks 46810113650 и Historical comparison 46810113843 успешно завершены. Runner и CLI диагностики отклоняют сохранения с начальным капиталом, отличным от 50 USDT (2f7cc9f, 098ee00); тест e3e74a6 проверяет отказ обоих CLI и неизменность файла. CI теста на момент записи: []. Доказательств отдельного облачного процесса, постоянного диска, живой свежести и 72 часов нет. Без merge и реальных ордеров.


### Protective stops — 2026-12-02
- Opt-in completed-candle protective stops integrated in `56032f6`; initial risk retained for checkpoint recovery.
- Four regression tests added in `0c31c23` for Long/Short break-even, restore and monotonic trailing.
- CI for integration was in progress at inspection (46817023620, 46817023607); new test results not yet verified. Live WS reconnect and continuous paper session remain unverified. Synthetic margin is not an exact Bybit liquidation model. No real orders or main merge.


### Historical source correction — 2026-12-02
- CI 46817094786 passed, including mocked full WS reconnect, funding and protective stop recovery tests. Live reconnect remains unverified.
- Historical CI 46817094768 produced Binance Spot artifact; excluded from Bybit acceptance.
- bfd58db and c0ab671 remove Binance from comparison script and CI, add Bybit Spot pagination and reject other sources. New CI pending; regional HTTP failures must remain explicit. Linear 90-day comparison with funding and protective stops remains outstanding. No real orders or main merge.


### Linear research runner
- Trading checks 46817663522 passed; historical comparison 46817663591 failed with BTCUSDT Bybit HTTP 403. No alternative exchange used.
- f5840d3 adds research runner for eight strategies in long, short and both modes with opt-in isolated margin and protective stops. Funding events supplied explicitly; settlement after candle processing is approximate and can miss exits during settlement candle. Funding coverage, actual 90-day Linear history, chronological holdout and new CI remain unverified. No real orders.

- CI 46817771209 passed before new linear regression tests; historical CI 46817771222 failed. Commit 82a3aa5 adds two regression tests covering 24 combinations and invalid funding events. New test execution pending; no acceptance of actual funding coverage or 90-day history.

- CI 46818019785 passed linear regression tests; historical CI 46818020039 failed. d0b0a8f and f7f11df settle aligned funding before candle entries/exits. Added regression tests for same-candle exit and new entry exclusion. New CI pending; exact exchange timing and actual history still unverified.


## 02.12.2026 — безопасное чтение статуса ETH50

Исходный HEAD f7b86e3: PR #1 mergeable, Trading checks 46818168271 success. Historical comparison 46818168192 failed; журнал подтверждает BTCUSDT Bybit HTTP 403. Без обхода ограничений. CLI статуса теперь открывает только обычный файл без следования символьным ссылкам и без блокирующего открытия FIFO (d503a13); Linux-регрессия a5d3a32 проверяет ссылки, FIFO, каталог и сохранность исходного состояния. CI теста на момент записи: []. Отдельный облачный процесс, постоянный диск, живой поток, восстановление и 72 часа не подтверждены. Без merge и реальных ордеров.

### Browser history download
- Browser UI and public Bybit Linear candle downloader added in dd913e0 and b12fb3d. Exports 90-day JSON for BTC/ETH/SOL, progress and cancellation. CI 46818942125 passed; historical comparison 46818942128 failed. ff5a559 adds pagination, duplicate and HTTP 403 tests; new CI pending. Browser CORS and real full download not verified. Funding and mark-price history not included yet.

- CI 46819095899 passed browser downloader regression tests; historical CI 46819095913 failed. ecab1c7 adds public funding pagination; full funding coverage, browser integration, Mark Price and new CI remain pending. No real orders.
