# J Family 版本紀錄

## v1.6 第一階段：帳號安全（2026-10-03）

| 檔案 | 修改內容 |
|---|---|
| js/config.js | 新增 Firebase Authentication 初始化 |
| js/auth.js | 登入改用 Firebase Authentication；密碼不再存放於資料庫；角色由伺服器讀取；「記住帳密」改為只記住 Email；新註冊帳號預設為待核准；修改密碼需輸入目前密碼；移除預設管理員帳號自動建立功能 |
| index.html | 改用登入狀態監聽啟動系統；個人資料新增「目前密碼」欄位，Email 改為唯讀 |
| js/admin.js | 帳號管理新增「待核准」狀態與核准按鈕；管理員只能修改姓名（Email 為登入帳號） |
| database.rules.json | 新增資料庫安全規則（含 ticketCounter 工單編號計數器）：未登入或待核准者無法讀寫任何資料；一般成員不能修改自己的角色；國定假日僅管理員可修改 |

既有功能（總覽、工單、出勤、庫存、行事曆、管理）畫面與操作不變。

## v1.6 第二階段：工作日報與油資報表（2026-10-03）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 新檔：工作日報表單（客戶／案場／產品下拉與自行新增、拜訪人員自動帶入、工時跨夜、路線多目的地與油資計算、處理事項、支出）、日報紀錄（修改、刪除、複製 LINE 格式文字）、油資報表與 Excel 匯出（比照出差記錄表格式，檔名 YYYYMM_出差油資_姓名.xlsx）、管理頁的主檔停用與成員設定（中文姓名、所屬辦公室） |
| index.html | 導覽列新增「工作日報」、「油資報表」；管理頁新增主檔與成員設定區塊；右下角＋按鈕在日報頁為新增日報 |
| css/style.css | 新增日報相關樣式（檔案末端，既有樣式未更動） |
| database.rules.json | 新增 master、reports、settings、exportLog 規則：日報僅本人可修改刪除，系統設定僅管理員可修改 |

新增資料節點：master/customers、master/sites、master/products、reports/年-月/編號、settings、exportLog。users 新增 cname（中文姓名）、office（所屬辦公室）欄位。既有節點未更動。
公里數暫為手動輸入，Google 自動計算距離排在 v1.8。

## v1.6.1：公司客戶服務日報表連結（2026-10-03）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 日報送出後新增「填寫公司日報表」按鈕，開啟公司 Google 表單並預先填入：日期、填表人、範疇（FMX 為半導體，海辰／中和為能源）、地點（客戶_案場）、設備名稱（產品）、問題與今日工作事項（處理事項）；日報紀錄的按鈕改為「LINE 文字／公司日報表」；日報成員設定新增「公司日報表填表人」 |

users 新增 formName 欄位。表單欄位編號取自 2026-10-03 的表單網頁，表單若重建需更新。

## v1.6.2：雜項支出與報表（2026-10-03）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 日報「支出」改為「雜項支出」，每筆需選類別（停車費、住宿費、運費、餐費、公共交通運輸費、五金、零件/耗材、其他），說明改為選填；「油資／支出」頁新增雜項支出報表，依人員與類別彙整（不含油資），工程師可自行產生本人報表，管理員可選全部人員；匯出 Excel 含雜項支出總表（人員×類別，公式加總）與各人員明細，檔名 YYYYMM_雜項支出_姓名.xlsx；LINE 文字「支出」欄改列類別與金額 |
| css/style.css | 雜項支出輸入列樣式，手機版說明欄換到第二行 |
| index.html | 導覽列「油資報表」改名為「油資／支出」；原油資報表功能不變 |

reports 的 exps 新增 cat（類別）欄位；舊資料未分類者歸入「其他」。

## v1.6.3：公司日報表填表人名單可維護（2026-10-03）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 管理頁「日報成員設定」新增填表人名單欄位，管理員可直接增減名字（存於 settings/gformNames），不需修改程式；未設定時沿用預設六人 |
| css/style.css | 名單欄位樣式 |

## v1.7：公里數自動計算（2026-10-03）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 路線區新增「自動計算公里」：以 Google Routes API 計算空白路段的行車公里數與時間，全部路段皆為自動計算時，行車時間加總帶入交通時間（以 0.5 小時為單位，可修改）；同一路段結果存於 distCache，之後任何人走相同路段直接沿用，不再呼叫 Google；地址缺漏或不精確的路段會列出請手動輸入 |
| js/dailyreport.js（管理頁） | 「客戶／案場／產品」的案場新增「地址」按鈕，管理員可修改地址，支援門牌地址或 Google Plus Code |
| css/style.css | 自動計算按鈕與「自動・約 N 分鐘」標示樣式 |
| database.rules.json | 新增 distCache 規則 |

新增資料節點 distCache。原規劃 v1.7 每日彙整 Email 順延為 v1.8。

## v1.7.1：隱藏出勤打卡與行事曆（2026-10-03）

| 檔案 | 修改內容 |
|---|---|
| index.html | 導覽列隱藏「出勤打卡」、「行事曆」；總覽隱藏「今日出勤」統計與今日出勤表；管理頁隱藏「假日管理」；不再讀取 attendance、events、holidays 資料（ENABLE_ATT_CAL = false） |
| css/style.css | 新增 jf-hidden 樣式；工單的「加入行事曆」按鈕一併隱藏 |

僅隱藏不刪除：程式與資料庫資料全部保留，日後將 ENABLE_ATT_CAL 改為 true 並移除 jf-hidden 即可恢復。

## v1.7.2：案場自動帶出產品、金鑰改由管理頁設定（2026-10-03）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 選擇案場時自動帶出該案場的產品（工程師手動改過則不覆蓋）；新案場第一次填日報後記住所選產品；Google 路線金鑰改存於資料庫 settings/gmapsKey，由管理頁「日報成員設定」輸入（畫面只顯示前後四碼，儲存後輸入欄即清空），程式碼不再包含金鑰，日後更新 dailyreport.js 不需重新填寫 |

## v1.8：每日工作日報彙整 Email（2026-10-03）

24 小時 PC 端程式（不在本網站 repo 內，存放於 jfamily-notify 資料夾）：

| 檔案 | 內容 |
|---|---|
| daily-digest.js | 讀取前一天的工作日報，依群組固定格式彙整，主旨含回報人數，最上方列未回報名單，以公司信箱寄給 Jason；前一天無人填報則不寄；支援 --dry 預覽、--test 測試、--date 指定日期；執行紀錄寫入 digest.log |
| digest.config.json | SMTP 設定（pollux3.url.com.tw:587）、收件人、略過名單 |
| run-digest.bat | 供工作排程器每天 08:00 執行 |

LINE 推播（monitor.js）已停用。

## v1.9：待追蹤事項（2026-10-03）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 處理事項每條可切換「完成／待追蹤」（預設完成），待追蹤可選填預計完成日；新增「待追蹤」頁：未結案件數、超過 7 天件數、逾期件數，依客戶／案場分組顯示已掛天數，可結案（選填結案說明）與重新開啟；填日報選到有未結案事項的案場時，表單上方提示並可直接結案；日報紀錄標示待追蹤／已結案；刪除日報時一併移除其待追蹤事項 |
| index.html | 導覽列新增「待追蹤」 |
| css/style.css | 待追蹤相關樣式 |
| database.rules.json | 新增 tracking 規則：本人或管理員可結案 |

新增資料節點 tracking；reports 新增 itemMeta 欄位。LINE 文字與公司日報表格式不變。

## v1.9.1：LINE 文字與公司日報表加註待追蹤（2026-10-03）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | LINE 文字、公司日報表的「問題」與「今日工作事項」中，待追蹤事項後加註「（待追蹤，預計 MM/DD）」，已結案者加註「（已結案）」；公司日報表「預計完成時間」帶入各待追蹤事項的預計完成日（例：第2項 2026/10/05；第3項 未定） |
| daily-digest.js（PC 端） | 每日彙整信同樣加註待追蹤／已結案 |

## v1.9.2：每日彙整信收件人可在管理頁設定（2026-10-03）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 管理頁「日報成員設定」新增「每日彙整信收件人」，可輸入多個 Email（逗號分隔），存於 settings/digestTo |
| daily-digest.js（PC 端） | 收件人改為優先讀取管理頁設定，未設定時沿用 digest.config.json；預覽與紀錄顯示實際收件人 |

## v1.9.3：油資報表可選日期區間（2026-10-05）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 油資報表新增「期間」選項：依月份（預設，與原本相同）或自訂日期區間（可跨月，最長 12 個月）；區間匯出的標題為「竑瑞科技 2026.09.21～10.20出差記錄表」，檔名為「20260921-20261020_出差油資_姓名.xlsx」，格式其餘不變 |

## v2.0：總覽改版、內勤、休假、停班與未填提醒（2026-10-05）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 總覽依身分切換：主管視角（最近工作日回報、待追蹤焦點、本月人天與費用、近 7 天案場動態、本月人力分布）、工程師視角（今日提醒、未填日期一鍵補填、我的待追蹤、我的本月數字、最近日報、指派工單）；日報新增外勤／內勤切換，內勤不需客戶案場產品與路線、不交公司日報表；休假登記（一次登記一段日期，管理員可代登記）；公司停班登記（颱風假等，可選全公司或單一辦公室）；國定假日與官方補班日納入工作日判斷；未填提醒起算日設定；雜項支出報表自訂日期區間（併入 v1.9.3 油資日期區間） |
| index.html | 總覽頁加入新版區塊；管理頁恢復國定假日管理 |
| css/style.css | 總覽、內勤切換、休假與提醒樣式 |
| database.rules.json | 新增 leave、workdays、closures 規則 |

24 小時 PC 端：daily-digest.js（休假、國定假日、補班日、公司停班、內勤格式）、update-holidays.js（新增，每月自動下載人事行政總處官方日曆）。

## v2.1：個人預設起點、指定人員停班（2026-10-05）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 日報成員設定新增「預設起點」（依所屬辦公室、頭份、南部或指定案場，例如駐點 TSMC／F22A），由管理員設定，工程師每筆日報仍可視情況更改起點；公司停班登記範圍新增「只有某位成員」 |
| daily-digest.js（PC 端） | 公司停班支援指定成員 |

users 新增 defaultOrigin 欄位。

## v2.2：Service Report、自訂預設起點、主檔刪除（2026-10-05）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 日報紀錄新增「Service Report」：以公司範本產出 Excel，自動帶入日期、客戶地址、服務明細、進出場時間、交通時數；可勾選同案場前後 30 天的多筆日報（多天或多位同仁合併一張）；CSR No. 依日期自動編號 CSR-YYYYMMDD-0001；客戶全名、門禁卡號、機台資料第一次填寫後自動記住；休息時數於工時超過 6 小時預設 1；開立紀錄可重新匯出。預設起點新增「自訂地點」（由管理員填寫簡稱與地址）；客戶／案場／產品清單預設隱藏已停用項目，已停用且未被使用的項目可刪除 |
| assets/sr_template.xlsx | 新檔：Service Report 範本 |
| css/style.css | Service Report 視窗樣式 |
| database.rules.json | 新增 equipment、badges、srLog 規則 |

Service Report 服務時數公式調整為「(出場日期＋出場時間)－(進場日期＋進場時間)」以支援跨夜，其餘與範本相同。

## v2.3：待追蹤更新進度、主管格式工作週報（2026-10-06）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 待追蹤事項新增「更新進度」：可在待追蹤頁或填日報時的案場提示中，以一句話記錄進展，依日期累積顯示；管理員於待追蹤頁可匯出「工作週報」Excel（比照主管慣用格式）：「週報」頁為未結案及當週結案的事項，欄位為客戶名稱、聯絡人、項目、本週進度（開立、各次進度、結案或逾期）、Owner、DOC（相關 Service Report 編號）；「行程」頁為當週每筆日報、休假與公司停班，依日期排列 |
| css/style.css | 進度紀錄樣式 |

tracking 新增 notes 子節點（沿用既有安全規則，不需重新發布）。

## v2.4：工作週報改為案場週況版（2026-10-06）

| 檔案 | 修改內容 |
|---|---|
| js/dailyreport.js | 包含 v2.3 全部內容（待追蹤更新進度）；工作週報匯出改為三頁：「案場週況」本週有到場或仍有未結案事項的案場，含燈號（紅：逾期、黃：未結案、綠：正常）、本週到場次數與人天、處理摘要、未結案事項與最新進度、Owner、DOC；「行程」每位工程師一週出勤表（外勤、內勤、休假、停班、未填、假日）；「案場履歷」累積所有曾有服務紀錄的案場，含地址、產品、聯絡人與歷次服務紀錄 |
| css/style.css | 同 v2.3 |
| js/weekly-builder.js | 新檔：週報產生邏輯，網頁匯出與 24 小時 PC 自動寄送共用 |
| 管理頁 | 新增「工作週報收件人」，每週一 08:30 自動寄出上週週報 Excel；留空則不寄 |

24 小時 PC：新增 weekly-report.js、weekly-builder.mjs、run-weekly.bat；需安裝 exceljs。

## v2.5：權限分級、原廠工單、人力負荷（2026-11-01）

| 檔案 | 修改內容 |
|---|---|
| js/perm.js | 新檔：權限四級（1 工程師、2 助理、3 副管理、4 主管）與附加權限（要填日報、庫存管理）；舊資料沒有等級時 admin 視為 4、eng 視為 1 |
| js/fabtickets.js | 新檔：原廠工單頁（Fabmatics Redmine，只讀）。統計、篩選（案場／狀態／負責人／只看等 GBG／近 30 天結案）、排序（逾期 → 等 GBG → 到期日）、藍燈等 GBG 回覆、紅燈等原廠回覆、逾期 N 天標籤、Redmine 連結、上次同步時間（超過 12 小時變紅） |
| js/dailyreport.js | 依等級調整權限：2 級以上看全員、匯出、請假與停班管理；3 級以上主檔；4 級成員設定。不需填日報者不列入應回報、未填提醒、回報狀態。總覽新增原廠工單摘要；工程師總覽「指派給我的原廠工單」；4 級新增「人力負荷」（本月／上月，單日超過 6 小時扣 1 小時午休） |
| js/weekly-builder.js | 出勤表只列需填日報者；新增「原廠工單」工作表（依案場：開啟、等 GBG、等原廠、逾期、本週新開、本週結案） |
| js/admin.js | 帳號管理改為設定等級、要填日報、庫存管理；核准新帳號預設 1 工程師 |
| js/inventory.js | 庫存編輯改為主管或有「庫存管理」權限者 |
| index.html | 「Issue Ticket」改為「原廠工單」（舊票單資料保留、畫面隱藏）；右下角「＋」隱藏（ENABLE_FAB）；管理頁卡片依等級顯示；總覽舊票單統計隱藏 |
| css/style.css | 原廠工單與人力負荷樣式（檔案末端） |
| database.rules.json | users 新增 tier、report、inv 欄位且本人不可自行修改；停班、請假、待追蹤、日報的他人資料管理改為 2 級以上；新增 fabTickets（登入成員可讀，只由 24 小時 PC 寫入） |

24 小時 PC：新增 fab-fetch.js（Redmine 擷取程式）、fab-sync.js（上傳 Firebase）、run-fabsync.bat；daily-digest.js 排除不需填日報者並在同步逾 12 小時時提醒；weekly-report.js 附上原廠工單統計；weekly-builder.mjs 與網站同步。排程任務「Fabmatics 工單同步」每天 06:55、13:55、18:55、23:55 由 Claude 擷取，PC 工作排程器每小時 :20 上傳。

## v2.5.1：FMX Issue Ticket 更名（2026-11-01）

「原廠工單」更名為「FMX Issue Ticket」，導覽列移到「待追蹤」之後；週報工作表、信件用詞同步更新。

## v2.6：戰情總覽、月報、Hana 出勤小叮嚀（2026-11-01）

| 檔案 | 修改內容 |
|---|---|
| js/stats-core.js | 新檔：月度統計核心（出勤、工時、估算加班、連續出勤、未填、案場與客戶人天、待追蹤），網頁與 24 小時 PC 共用（PC 版 stats-core.mjs） |
| js/dailyreport.js | 總覽改為戰情風格：2 級以上看數字卡（近 6 個月趨勢）、全員出勤熱力圖、回報率、客戶人力分布、每日出勤人數、待追蹤天數分布、FMX Issue Ticket 依案場長條；4 級另有人力負荷與 Hana 小叮嚀總覽。工程師看自己的指標、出勤日曆、近 6 個月工時、Hana 小叮嚀、與我相關的 FMX Issue Ticket。總覽可切換本月／上月。管理頁新增「月報收件人」 |
| js/fabtickets.js | 「與我相關」：負責人、開單人或曾留言者 |
| css/style.css | 戰情總覽樣式 |
| database.rules.json | 新增 stats（團隊：2 級以上；個人：本人與 4 級）、advice（本人與 4 級）；兩者只由 24 小時 PC 寫入 |

24 小時 PC：新增 stats-core.mjs、stats-nightly.js（每晚統計，run-stats.bat）、monthly-report.js（一頁式月報 PDF，run-monthly.bat）、advice-sync.js（Hana 小叮嚀上傳，併入 run-fabsync.bat）；fab-fetch.js 增加開單人與留言人；fab-sync.js 的案場名稱改為 J Family 案場（Fab14→tsmc／F14A、VisEra→采鈺／新竹廠）。Claude 排程任務：Hana 每週小叮嚀（每週一）、月報重點與每月小叮嚀（每月 1 號）。

## v2.6.1：油資里程緩衝（2026-11-01）

| 檔案 | 修改內容 |
|---|---|
| js/stats-core.js | 新增里程緩衝計算：每段單程未滿門檻加 s 公里、門檻以上加 l 公里，同一人同一天合計後無條件進位；生效日前維持原公里數 |
| js/dailyreport.js | 管理頁新增「里程緩衝」設定（生效日、門檻、兩個緩衝值，預設 5／2／5，生效日留空＝不啟用）；油資報表加列 Google 公里、緩衝、報帳公里；Excel 起點/終點欄附註 Google 公里與緩衝、備註第 3 點說明算法；填日報時顯示含緩衝的里程；總覽與統計的油資改用報帳公里 |
| css/style.css | 設定列樣式 |

設定存在 settings/mileBuf（沿用既有規則，不需重新發布）。24 小時 PC：stats-core.mjs 更新；stats-nightly.js、monthly-report.js 傳入緩衝設定。

## v2.6.2：里程規則呈現方式、費用標示估算（2026-11-01）

1. 油資報表網頁不再另列 Google 公里與緩衝欄，只在表格下方顯示里程規則；匯出的 Excel 不加註記，行車公里數改以公式呈現（例如 =ROUNDUP(14.9+5+14.9+5,0)）。
2. 總覽費用標示「估算」；24 小時 PC 月報的費用改為「本月費用（估算）」並註明實際以報帳為準。

## v2.7：EBO Daily Update 與外部合作夥伴（2026-11-15）

| 檔案 | 修改內容 |
|---|---|
| js/ebo-core.js | 新檔（網頁與 24 小時 PC 共用，PC 版 ebo-core.mjs）：依欄名解析原廠 Daily Update 範本（可用欄位名稱對照表）、初次匯入機台／Fab／Shipment List、依機台數動態重建列並放回 LEGEND、延伸條件式格式與下拉選單、改寫摘要公式範圍、填入報告日期／回報人／今日重點、重建 Shipment List；djb2 雜湊判斷英文翻譯是否對應目前中文 |
| js/ebo.js | 新檔：🤖 EBO 頁（Fab 摘要、今日重點英文編輯與 Claude 草稿、ONSITE 名單、機台卡片含 FMX 工單燈號、Shipment List 編輯、匯出原廠格式 YYYYMMDD_EBO_AGV_Daily_Update.xlsx、主管設定：上傳範本／案場對應／欄位名稱對照）；工作日報 EBO 區塊；合作夥伴看英文介面 |
| js/dailyreport.js | EBO 案場的日報新增「EBO 機台進度」區塊（預設收合，勾選今天處理的機台更新）；送出後較新的日報才覆蓋機台狀態，並寫入當天 ONSITE 名單；成員設定表只列 GBG 成員 |
| js/perm.js | 新增 isPartner、canEbo（副管理以上或勾選 EBO 匯出） |
| js/admin.js | 帳號管理新增「EBO 匯出」勾選與「外部合作夥伴」身分 |
| js/fabtickets.js | 合作夥伴看英文介面 |
| index.html | 新增 EBO 頁籤；合作夥伴只顯示 EBO 與 FMX Issue Ticket，不載入日報等資料 |
| css/style.css | 新增 eb-* 樣式 |
| database.rules.json | 新增 ebo 節點規則（GBG 成員與合作夥伴可讀；ebo/daily、fabs、ship 限 EBO 匯出權限；ONSITE 名單 GBG 成員可寫；範本與對照表限主管）；fabTickets 開放合作夥伴讀取；成員不能自行修改 ebo 權限 |

24 小時 PC：新增 ebo-sync.js、ebo-core.mjs，run-fabsync.bat 加入 ebo-sync.js（每小時匯入翻譯、重算 ONSITE、產生 ebo-pending.json）。
Claude 排程「EBO 翻譯與每日重點草稿」每天 11:05／16:05／21:05（台北）讀 ebo-pending.json，寫 ebo-translated.json。
新增資料節點：ebo/robots、ebo/fabs、ebo/ship、ebo/daily、ebo/template、ebo/tplInfo、ebo/headerMap。users 新增 ebo（EBO 匯出）；role 新增 'partner'。

## v2.7.1：EBO 從 Excel 匯入更新、修改紀錄（2026-11-15）

| 檔案 | 修改內容 |
|---|---|
| js/ebo-core.js | 解析檔案的報告日期與今日重點；新增 diffImport 比對檔案與系統資料（機台、Shipment List、今日重點） |
| js/ebo.js | 「⬆ 從 Excel 匯入更新」（EBO 匯出權限）：先列出差異，系統資料比檔案新（例如之後的日報）或檔案日期與報告日期不同的項目預設不勾，勾選後才套用；機台與 Shipment List 的每次修改（日報、EBO 頁編輯、匯入、刪除、還原）寫入修改紀錄，可還原；可還原已刪除的機台 |
| css/style.css | 匯入與修改紀錄樣式 |
| database.rules.json | 新增 ebo/hist（只能新增、不能修改或刪除） |

新增資料節點：ebo/hist/{機台或 _ship}/{編號}。範本更換與整批覆蓋仍限主管。
