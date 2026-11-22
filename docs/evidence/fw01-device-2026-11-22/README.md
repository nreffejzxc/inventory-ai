# FW-01 device run — 2026-11-22

Development-build acceptance for the bulk CSV import screen, on the physical phone.

| Item | Value |
| --- | --- |
| Build | EAS `888d0228-0a9b-42cc-b32c-a0b91cb3c0f4`, profile `development`, version/runtime `1.0.2`, versionCode `10`, commit `0899c87` |
| Install | `adb install -r` over the existing app data; the stored session was re-established with the demo fixture login |
| Device | OPPO CPH1969, Android 11, wireless adb `192.168.1.4:5555` |
| Backend / Metro | local development server (`inventoryai_dev_db`) and Metro `8081`, both reverse-tunnelled |
| Tenant | `demo-preview@example.invalid` (reserved fixture); re-seeded after testing, **17/17 fixture checks** |
| Data safety | development database only; no production data, deployment, OTA or APK publication |

## Results

| Check | Observed |
| --- | --- |
| Invalid CSV preview | Server **422**; screen showed "The file has errors. Nothing was written", `line 2 · openinglocation`, and a copyable request reference. No product was written. |
| Valid CSV preview | **3 data rows**; 3 products, 3 opening-stock movements, 10 units. |
| Valid CSV apply | Server **201**; alert "3 product(s) created; 3 opening-stock movement(s) recorded." |
| Partial apply | 300-row file; a conflicting SKU was inserted after validation. Receipt **`PARTIAL`**: 299 products created, 0 stock, line 301 `SKU_ALREADY_EXISTS`. |
| Partial retry | After freeing the SKU, the same file and key resumed to **`COMPLETED`**: 300 products, 300 stock movements. The replayed response showed "300 product(s) created; 300 opening-stock movement(s) recorded." Two receipts in total, one per file. |
| Long apply | The 300-row apply outlived the mobile timeout (~3.5 minutes server-side). The screen kept the key and the retry finished the import — recorded as the first follow-up. |
| Picker automation | Files grid tiles ignored synthetic taps; list view plus D-pad/Enter selected the file. The app's own picker screen behaved correctly. |

## Screenshots

| File | Shows |
| --- | --- |
| `00-signed-in.png` | Signed-in app before navigation |
| `01-dashboard.png` | Demo fixture dashboard (9 in stock / 4 low / 1 out / 14 active / 136 units) |
| `02-picker.png` | Android document picker with the pushed CSVs |
| `03-picker-list.png` | Picker in list view (the view that accepted selection) |
| `04-import-complete.png` | Valid CSV completion alert |
| `05-partial-retry-complete.png` | 300-product/300-movement completion after the partial retry |
| `06-products-after-import.png` | Products list after the completed import |
| `07-validation-preview.png` | Invalid CSV 422 preview with the request reference |

The demo tenant was reseeded after the run, so the screenshots describe the state during testing,
not the current development data. The pushed CSVs were removed from the phone's `Download` folder.
