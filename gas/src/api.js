/**
 * Amazon商品調査リクエスト管理 Web API
 *
 * GitHub Actions からのHTTPリクエストを受け取り、
 * 未処理URLの取得および処理ステータスの更新を行う。
 */

function getSpreadsheet() {
  const spreadsheetId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (spreadsheetId) {
    return SpreadsheetApp.openById(spreadsheetId);
  }
  return SpreadsheetApp.getActiveSpreadsheet();
}

function isValidToken(token) {
  if (!token) return false;
  const validToken = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
  if (!validToken) return false;
  return token === validToken;
}

function createJsonResponse(data, statusCode) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

const COMPLETED_STATUSES = new Set(['完了', '無効なURL', '調査済（重複）', '重複リクエスト']);

/**
 * 1行のデータを検証・パースする（Cognitive Complexity低減）
 */
function parseRow(rowValues, rowNum) {
  const [timestamp, url, status, asin, processedAt, note] = rowValues;
  const urlStr = String(url || '').trim();
  const statusStr = String(status || '').trim();

  if (!urlStr || COMPLETED_STATUSES.has(statusStr)) {
    return null;
  }

  return {
    row: rowNum,
    timestamp: timestamp ? String(timestamp) : '',
    url: urlStr,
    status: statusStr || '未処理',
    asin: asin ? String(asin) : undefined,
    processedAt: processedAt ? String(processedAt) : undefined,
    note: note ? String(note) : undefined,
  };
}

/**
 * スプレッドシートから未完了のリクエスト行を抽出する
 */
function extractUnprocessedRequests(sheet, limit) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];

  const data = sheet.getRange(2, 1, lastRow - 1, 6).getValues();
  const unprocessed = [];

  for (let i = 0; i < data.length; i++) {
    const item = parseRow(data[i], i + 2);
    if (!item) continue;

    unprocessed.push(item);
    if (unprocessed.length >= limit) break;
  }

  return unprocessed;
}

/**
 * 各行のステータス更新を適用する（Cognitive Complexity低減・一括書き込みによる高速化）
 */
function applyRowUpdates(sheet, updates, now) {
  const maxRow = sheet.getLastRow();
  let updatedCount = 0;

  for (const update of updates) {
    const row = update.row;
    if (!row || row < 2 || row > maxRow) continue;

    const range = sheet.getRange(row, 3, 1, 4); // C列(status)〜F列(note)
    const current = range.getValues()[0];

    const status = update.status || current[0];
    const asin = update.asin !== undefined ? update.asin : current[1];
    const processedAt = now;
    const note = update.note !== undefined ? update.note : current[3];

    range.setValues([[status, asin, processedAt, note]]);
    updatedCount++;
  }

  return updatedCount;
}

/**
 * GET: 未処理のユーザーリクエスト一覧を取得
 * パラメータ:
 *   token: 認証トークン
 *   limit: 取得上限件数（デフォルト: 10）
 */
function doGet(e) {
  try {
    const token = e?.parameter?.token;
    if (!isValidToken(token)) {
      return createJsonResponse({ success: false, error: 'Unauthorized: Invalid or missing token' }, 401);
    }

    const limitParam = e?.parameter?.limit || '10';
    const limit = Math.max(1, Math.min(50, Number.parseInt(limitParam, 10)));
    const spreadsheet = getSpreadsheet();
    const sheet = spreadsheet.getSheets()[0];

    const requests = extractUnprocessedRequests(sheet, limit);

    return createJsonResponse({
      success: true,
      count: requests.length,
      requests: requests,
    });
  } catch (error) {
    return createJsonResponse({
      success: false,
      error: error?.message || String(error),
    }, 500);
  }
}

/**
 * 待ち件数に応じたGoogleフォーム確認メッセージを生成
 * （※フォームにセットするメッセージは「次に送信するユーザー自身」を含むため pendingCount + 1 件となる）
 */
function generateConfirmationMessage(pendingCount) {
  const totalCount = Math.max(1, pendingCount + 1);
  let queueText = '';

  if (totalCount <= 9) {
    queueText =
      '【現在の調査状況・目安】\n' +
      (totalCount === 1
        ? '・現在の調査待ち: 1 件（今回受付分）\n'
        : `・現在の調査待ち: 約 ${totalCount} 件（今回受付分を含む）\n`) +
      '・調査開始の目安: 次回実行時（約8時間以内）に調査が開始される見込みです。\n';
  } else {
    const estimatedHours = Math.ceil(totalCount / 9) * 8;
    queueText =
      '【現在の調査状況・目安】\n' +
      `・現在の調査待ち: 約 ${totalCount} 件（今回受付分を含む）\n` +
      `・調査開始の目安: およそ ${estimatedHours} 時間以内（8時間ごとに最大9件ずつ順次調査中）\n`;
  }

  return (
    '送信が完了しました。リクエストありがとうございます！\n\n' +
    queueText + '\n' +
    '※既に記事が存在する場合や無効なURLの場合はスキップされるため、より早く開始される場合があります。\n' +
    '※調査結果は当サイトにて自動公開されます。'
  );
}

/**
 * スプレッドシートの未完了件数を集計し、フォーム送信完了画面のメッセージを最新化する
 */
function updateConfirmationMessage() {
  try {
    const formId = PropertiesService.getScriptProperties().getProperty('FORM_ID');
    if (!formId) return;

    const form = FormApp.openById(formId);
    const spreadsheet = getSpreadsheet();
    const sheet = spreadsheet.getSheets()[0];
    const lastRow = sheet.getLastRow();

    let pendingCount = 0;
    if (lastRow > 1) {
      const data = sheet.getRange(2, 2, lastRow - 1, 2).getValues(); // B列(URL), C列(ステータス)
      for (const [rawUrl, rawStatus] of data) {
        const url = String(rawUrl || '').trim();
        const status = String(rawStatus || '').trim();
        if (url && !COMPLETED_STATUSES.has(status)) {
          pendingCount++;
        }
      }
    }

    const message = generateConfirmationMessage(pendingCount);
    form.setConfirmationMessage(message);
  } catch (error) {
    Logger.log('Failed to update confirmation message: ' + error);
  }
}

const ASYNC_UPDATE_HANDLER = 'runScheduledConfirmationMessageUpdate';

/**
 * 指定ハンドラ名のプロジェクトトリガーをすべて削除する
 */
function deleteTriggersByHandler(handlerName) {
  const triggers = ScriptApp.getProjectTriggers();
  for (const trigger of triggers) {
    if (trigger.getHandlerFunction() === handlerName) {
      ScriptApp.deleteTrigger(trigger);
    }
  }
}

/**
 * 時間主導ワンショットトリガーで実行される確認メッセージ更新ハンドラ
 * （実行後に自身のトリガーを削除し、GASトリガー上限の枯渇を防ぐ）
 */
function runScheduledConfirmationMessageUpdate() {
  try {
    updateConfirmationMessage();
  } finally {
    deleteTriggersByHandler(ASYNC_UPDATE_HANDLER);
  }
}

/**
 * フォーム確認メッセージ更新を時間主導トリガーで非同期スケジュールする
 * （doPost内で FormApp.openById を直接呼ぶと Web App タイムアウト(404)の原因になるため分離）
 */
function scheduleConfirmationMessageUpdate() {
  try {
    deleteTriggersByHandler(ASYNC_UPDATE_HANDLER);
    ScriptApp.newTrigger(ASYNC_UPDATE_HANDLER)
      .timeBased()
      .after(5000)
      .create();
  } catch (error) {
    Logger.log('Failed to schedule confirmation message update: ' + error);
  }
}

/**
 * フォーム送信時トリガー用ハンドラ
 */
function onFormSubmit(e) {
  updateConfirmationMessage();
}

/**
 * POST: 処理完了・ステータス更新
 * ペイロード:
 * {
 *   "token": "...",
 *   "updates": [
 *     { "row": 2, "status": "完了", "asin": "B0XXXXXXXX", "note": "..." }
 *   ]
 * }
 */
function doPost(e) {
  try {
    if (!e?.postData?.contents) {
      return createJsonResponse({ success: false, error: 'Empty post body' }, 400);
    }

    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (_err) {
      return createJsonResponse({ success: false, error: 'Invalid JSON payload' }, 400);
    }

    if (!isValidToken(payload?.token)) {
      return createJsonResponse({ success: false, error: 'Unauthorized: Invalid or missing token' }, 401);
    }

    if (!Array.isArray(payload?.updates) || payload.updates.length === 0) {
      return createJsonResponse({ success: true, updatedCount: 0, message: 'No updates provided' });
    }

    const spreadsheet = getSpreadsheet();
    const sheet = spreadsheet.getSheets()[0];
    const now = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');

    const updatedCount = applyRowUpdates(sheet, payload.updates, now);

    // フォーム確認メッセージ更新（FormApp.openById）は処理が重くWeb Appタイムアウト（404）の原因となるため、
    // ワンショットの時間主導トリガーで非同期に最新化する。
    if (updatedCount > 0) {
      scheduleConfirmationMessageUpdate();
    }

    return createJsonResponse({
      success: true,
      updatedCount: updatedCount,
      timestamp: now,
    });
  } catch (error) {
    return createJsonResponse({
      success: false,
      error: error?.message || String(error),
    }, 500);
  }
}
