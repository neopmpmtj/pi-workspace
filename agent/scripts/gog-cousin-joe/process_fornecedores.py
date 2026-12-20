#!/usr/bin/env python3
"""
Process "Mapas de Fornecedores" emails from Cousin João Rafael.
Usage: python3 process_fornecedores.py <gmailMessageId>

Content guard (2026-10-14): refuses any workbook lacking the 'Docto Detecção Auto' sheet
(and fails safe when openpyxl can't read the file) — Joe also sends other xlsx (salary slips),
which must NEVER reach this pipeline. On refusal: no reply is sent, exit code 2.
"""

import subprocess, json, os, sys, re

FOLDER_ID = "1mJGe_dRTAzWCsD_4z517rYJTixTtjLRk"
JOE_EMAIL = "jrafaeljulio@gmail.com"
PEDRO_EMAIL = "pmpmtj@hotmail.com"
TEMP_DIR = "/tmp/cousin-joe-processing"

def run(cmd, check=True):
    """Run a command and return CompletedProcess."""
    result = subprocess.run(cmd, capture_output=True, text=True)
    if check and result.returncode != 0:
        print(f"  ERROR: {result.stderr[:300]}")
    return result

def main():
    if len(sys.argv) < 2:
        print("Usage: process_fornecedores.py <gmailMessageId>")
        sys.exit(1)

    msg_id = sys.argv[1]
    
    os.makedirs(TEMP_DIR, exist_ok=True)

    # 0. Clear the finished jobs folder first
    #    This prevents old files from accumulating and being re-sent.
    #    Previous runs' files are already in sent email replies — no backup needed.
    print("=== Step 0: Clearing cousin_joe_finished_jobs folder ===")
    r = run(["gog", "drive", "files", "list", "--parent", FOLDER_ID, "--max", "50", "--json"], check=False)
    if r.returncode == 0 and r.stdout.strip():
        try:
            folder_data = json.loads(r.stdout)
            files_in_folder = folder_data.get("files", [])
            print(f"  Found {len(files_in_folder)} file(s) to delete")
            for f in files_in_folder:
                fid = f.get("id", "")
                fname = f.get("name", "unknown")
                dr = run(["gog", "drive", "files", "delete", fid, "--json"], check=False)
                if dr.returncode == 0:
                    print(f"  Deleted: {fname} ✓")
                else:
                    print(f"  Delete FAILED for {fname}: {dr.stderr[:100]}")
            print(f"  Folder cleared ✓")
        except json.JSONDecodeError:
            print(f"  WARNING: could not parse folder listing, proceeding anyway")
    else:
        print(f"  Folder already empty or could not list contents")

    # 1. Get message details and attachments
    print("=== Step 1: Fetching message and attachments ===")
    result = run(["gog", "gmail", "get", msg_id, "--format", "full", "--json"])
    if result.returncode != 0:
        print("FATAL: Could not fetch message")
        sys.exit(1)

    data = json.loads(result.stdout)
    subject = data.get("headers", {}).get("subject", "Unknown")
    attachments = data.get("attachments", [])

    if not attachments:
        print("No attachments found. Nothing to do.")
        sys.exit(0)

    # Extract month/year from subject
    month_match = re.search(r'(Janeiro|Fevereiro|Março|Abril|Maio|Junho|Julho|'
                            r'Agosto|Setembro|Outubro|Novembro|Dezembro)[/.](\d{4})',
                            subject, re.IGNORECASE)
    # No month/year in the subject (e.g. COZY JAKIRE) -> omit the period entirely
    # instead of writing "desconhecido" into the Drive filename and reply subject.
    period = month_match.group(0) if month_match else ""

    print(f"Subject: {subject}")
    print(f"Period: {period}")
    print(f"Attachments: {len(attachments)}")

    # 2. Download all attachments
    print(f"\n=== Step 2: Downloading {len(attachments)} attachments ===")
    local_files = []
    for i, att in enumerate(attachments):
        fname = att["filename"]
        att_id = att["attachmentId"]
        company = fname.split(" - ")[0]
        local_name = os.path.join(TEMP_DIR, f"input_{i}.xlsx")
        print(f"[{i}] {company}: downloading...")
        r = run(["gog", "gmail", "attachment", msg_id, att_id, "--out", local_name])
        if r.returncode != 0:
            print(f"  SKIPPING {company}: download failed")
            continue
        local_files.append({
            "index": i, "company": company, "local": local_name,
            "origName": fname
        })

    if not local_files:
        print("FATAL: No files downloaded successfully")
        sys.exit(1)

    # 2.5 CONTENT GUARD — only Mapas workbooks may enter the pipeline.
    #     Joe also sends other xlsx (salary slips/Recibos, etc.). Refuse anything
    #     that doesn't contain the 'Docto Detecção Auto' sheet, BEFORE any auto-reply.
    print(f"\n=== Step 2.5: Content guard (require 'Docto Detecção Auto' sheet) ===")
    REQUIRED_SHEET = "Docto Detecção Auto"
    try:
        import openpyxl
        have_openpyxl = True
    except Exception:
        have_openpyxl = False
    valid_files = []
    for item in local_files:
        if not have_openpyxl:
            print(f"  [{item['index']}] {item['company']}: REFUSED — openpyxl unavailable, cannot verify")
            continue
        try:
            wb = openpyxl.load_workbook(item["local"], read_only=True)
            names = [(n or "").strip() for n in wb.sheetnames]
            wb.close()
        except Exception as e:
            print(f"  [{item['index']}] {item['company']}: REFUSED — unreadable xlsx ({e})")
            continue
        if REQUIRED_SHEET in names:
            print(f"  [{item['index']}] {item['company']}: OK — '{REQUIRED_SHEET}' present ✓")
            valid_files.append(item)
        else:
            print(f"  [{item['index']}] {item['company']}: REFUSED — sheets={names}")
    if not valid_files:
        print("\nFATAL: No workbook contains the required sheet — not a Mapas de Fornecedores request.")
        print("No reply sent to Joe. Nothing processed.")
        sys.exit(2)
    local_files = valid_files

    # 3. Process each file: upload → rename → add SUM → move → export
    print(f"\n=== Step 3: Processing {len(local_files)} files ===")
    exports = []
    for item in local_files:
        company = item["company"]
        print(f"[{item['index']}] {company}:")

        # Upload to Drive with conversion
        r = run(["gog", "drive", "upload", item["local"], "--convert", "--json"])
        if r.returncode != 0:
            print(f"  SKIPPING: upload failed")
            continue
        fid = json.loads(r.stdout)["file"]["id"]

        # Rename
        new_name = f"{company} - Mapa de Fornecedores - (editavel)"
        if period:
            new_name += f" - {period}"
        r = run(["gog", "drive", "rename", fid, new_name, "--json"])

        # Read column G to find last row
        r = run(["gog", "sheets", "get", fid, "'Docto Detecção Auto'!G1:G200", "--json"])
        if r.returncode != 0:
            print(f"  SKIPPING: could not read sheet")
            continue
        values = json.loads(r.stdout).get("values", [])

        last_row = 0
        for idx, row in enumerate(values):
            if row and row[0] and row[0].strip():
                last_row = idx + 1

        if last_row < 2:
            print(f"  SKIPPING: only {last_row} data rows in column G")
            continue

        sum_row = last_row + 1
        val_last = values[last_row-1][0]
        val_prev = values[last_row-2][0]
        formula = f"=SUM(G{last_row-1}:G{last_row})"
        target = f"'Docto Detecção Auto'!G{sum_row}"

        print(f"    G{last_row-1}={val_prev}, G{last_row}={val_last} → {formula} at G{sum_row}")

        # Add SUM formula
        r = run(["gog", "sheets", "update", fid, target, formula, "--json"])
        if r.returncode != 0:
            print(f"  WARNING: formula may have failed")
        else:
            print(f"    Formula OK ✓")

        # Move to folder
        r = run(["gog", "drive", "move", fid, "--parent", FOLDER_ID, "--json"], check=False)

        # Export as xlsx
        export_name = os.path.join(TEMP_DIR, f"output_{item['index']}_{company.replace(' ', '_').replace('-', '_')}_editavel.xlsx")
        r = run(["gog", "sheets", "export", fid, "--out", export_name, "--format", "xlsx"])
        if r.returncode == 0 and os.path.exists(export_name):
            exports.append(export_name)
            print(f"    Exported ✓")
        else:
            print(f"    Export FAILED")

    if not exports:
        print("\nFATAL: No files exported")
        sys.exit(1)

    # 4. Reply to João Rafael
    print(f"\n=== Step 4: Sending reply with {len(exports)} attachments ===")
    body = (
        f"Caro João Rafael,\n\n"
        f"Seguem em anexo os ficheiros formatados com a soma das duas últimas linhas "
        f"da coluna G (VALOR DO DOCUMENTO), conforme solicitado.\n\n"
        f"Um abraço,\n"
        f"Pedro Julio AI Assistant PI"
    )

    cmd = [
        "gog", "gmail", "send",
        "--to", JOE_EMAIL,
        "--cc", PEDRO_EMAIL,
        "--subject", ("RE: Mapas de Fornecedores - " + period) if period
                    else "RE: Mapas de Fornecedores",
        "--body", body,
        "--reply-to-message-id", msg_id,
    ]
    for exp in exports:
        cmd.extend(["--attach", exp])

    r = run(cmd)
    if r.returncode == 0:
        try:
            result_data = json.loads(r.stdout) if r.stdout.strip() else {}
        except json.JSONDecodeError:
            result_data = {}
        print(f"  Reply sent! Message ID: {result_data.get('messageId', 'unknown')}")

        # 5. Archive original message (remove INBOX label) so it won't be re-processed
        print(f"\n=== Step 5: Archiving original message ===")
        r = run(["gog", "gmail", "messages", "modify", msg_id, "--remove", "INBOX", "--json"], check=False)
        if r.returncode == 0:
            print(f"  Archived ✓ (INBOX label removed)")
        else:
            print(f"  Archive warning: {r.stderr[:200]}")
    else:
        print(f"  Reply FAILED: {r.stderr[:300]}")

    # Summary
    print(f"\n=== COMPLETE ===")
    print(f"Files processed: {len(exports)}/{len(local_files)}")
    print(f"Reply sent to: {JOE_EMAIL}")
    print(f"CC: {PEDRO_EMAIL}")
    print(f"Drive folder: https://drive.google.com/drive/folders/{FOLDER_ID}")

if __name__ == "__main__":
    main()
