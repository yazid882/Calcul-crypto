# Calcul-crypto — حاسبة العملات الرقمية

![Calcul-crypto preview](docs/preview.svg)

> الصورة أعلاه رسم توضيحي لمعاينة الواجهة (Preview illustration)، وليست لقطة شاشة فعلية.
> L'image ci-dessus est une illustration d'aperçu, pas une capture d'écran.

تطبيق ويب قابل للتثبيت (PWA) يعمل على الهاتف والحاسوب، بالعربية (RTL) مع إمكانية التبديل إلى الفرنسية، وبمظهر داكن/فاتح. بدون أي مكتبات خارجية وبدون خطوة بناء (build): HTML/CSS/JavaScript فقط.

Application web installable (PWA) pour mobile et ordinateur, en arabe (RTL) avec bascule en français, thème sombre/clair, sans dépendance ni étape de build.

## المميزات / Fonctionnalités

1. **المحوّل / Convertisseur** — تحويل بين العملة الرقمية (BTC, ETH, BNB, SOL, XRP, DOGE, ADA) والعملة النقدية (MAD/USD/EUR)، بسعر يدوي أو سعر مباشر اختياري من CoinGecko (بالدولار، يُحوَّل بسعر صرف قابل للتعديل)، مع زر تبديل الاتجاه ونسخ النتيجة. عند فشل الجلب تظهر رسالة واضحة ويبقى الوضع اليدوي متاحاً.
2. **الربح والخسارة / Profit-Perte** — سعر الشراء والبيع، الكمية أو المبلغ المستثمر، رسوم الشراء والبيع %: الربح الإجمالي، الرسوم، الربح الصافي، ROI، وسعر التعادل.
3. **متوسط الشراء / Prix moyen** — قائمة عمليات شراء ديناميكية (إضافة/حذف): مجموع المستثمر، مجموع العملات، متوسط سعر الدخول، القيمة الحالية والربح/الخسارة.
4. **خطة DCA** — مبلغ دوري، التكرار، عدد الفترات، نمو سنوي مفترض (سيناريو افتراضي، ليس توقّعاً): مجموع المستثمر والقيمة المتوقعة والربح.
5. **Staking / APY** — المبلغ الأساسي، APY %، المدة بالأشهر، تكرار التركيب: المبلغ النهائي، المكافآت، المعدل السنوي الفعلي.
6. **النسبة المئوية / Pourcentage** — نسبة التغيّر والمضاعِف بين سعرين، والسعر اللازم لتحقيق نسبة مستهدفة (+x% / −x%).
7. **حجم الصفقة / Taille de position** — رأس المال، المخاطرة %، الدخول، وقف الخسارة، رافعة اختيارية، هدف بمضاعف R: حجم الصفقة نقداً وبالعملات، أقصى خسارة، الهامش، سعر جني الربح، وسعر تصفية تقريبي عند الرافعة > 1 (تقدير فقط).
8. **المحفظة / Portefeuille** — إضافة/تعديل/حذف العملات، بحث وفرز، المجاميع (التكلفة، القيمة، الربح/الخسارة، نسبة التوزيع %).
9. **السجل / Historique** — حفظ أي حساب بزر «حفظ في السجل» بعد الحساب، عرض التفاصيل، حذف عنصر، مسح الكل (مع تأكيد)، تصدير واستيراد JSON مع التحقق من الملف.

**البيانات محلية بالكامل**: المحفظة والسجل والإعدادات (اللغة، المظهر، العملة) تُحفظ في IndexedDB داخل متصفحك، مع بديل localStorage ورسالة تنبيه إذا لم تكن IndexedDB متاحة. لا يُرسل أي شيء إلى خادم (باستثناء طلب السعر المباشر الاختياري إلى CoinGecko عند ضغط الزر).

## التشغيل / Lancement

يلزم خادم محلي بسيط (لأن التطبيق يستعمل ES modules وService Worker):

```bash
# الخيار 1: Node
npx serve .

# الخيار 2: Python
python3 -m http.server 8000
```

ثم افتح `http://localhost:3000` (مع serve) أو `http://localhost:8000` (مع Python). يمكن تثبيت التطبيق من المتصفح كـ PWA، ويعمل دون اتصال بعد أول تحميل (عدا السعر المباشر).

## الاختبارات / Tests

```bash
npm test        # node --test — يتطلب Node 20+
```

تغطي الاختبارات جميع الدوال الحسابية في `js/calc.js`، بما فيها الحالات الحدّية: الصفر، القيم السالبة المرفوضة، الرسوم، سعر التعادل، متوسط DCA، تركيب Staking، وحجم الصفقة. كما يعمل GitHub Actions (`.github/workflows/test.yml`) على تشغيل الاختبارات تلقائياً عند كل push أو pull request، و`pages.yml` ينشر التطبيق على GitHub Pages من فرع `main` (يلزم تفعيل Pages بمصدر GitHub Actions في إعدادات المستودع).

## بنية المشروع / Structure

```
calcul-crypto/
├── index.html                 # الواجهة (9 أقسام)
├── css/style.css              # التنسيق، RTL، داكن/فاتح
├── js/
│   ├── calc.js                # دوال حسابية نقية (تُختبر بـ Node)
│   ├── db.js                  # IndexedDB + بديل localStorage
│   ├── i18n.js                # ترجمات العربية/الفرنسية
│   └── app.js                 # ربط الواجهة بجميع الأزرار
├── manifest.webmanifest       # PWA
├── sw.js                      # العمل دون اتصال
├── icons/icon.svg
├── docs/preview.svg           # رسم معاينة للـ README
├── tests/calc.test.mjs        # اختبارات node:test
├── android/                   # تطبيق Android (APK) — انظر android/README.md
├── .github/workflows/         # test.yml + pages.yml
├── package.json
├── LICENSE                    # MIT
└── .gitignore
```

## تطبيق Android

توجد نسخة Android حقيقية قابلة للتثبيت في مجلد [`android/`](android/README.md):
نفس الواجهة والحاسبات مضمّنة داخل التطبيق وتعمل دون اتصال، مع استيراد/تصدير
JSON ونسخ النتائج عبر Android. الإصدار الحالي 1.2.0 (targetSdk 36) مع بانر إعلاني AdMob أسفل الشاشة (نسخة اختبار بمعرفات Google التجريبية متاحة للتحقق؛ لا تنقر أبداً على إعلانات النسخة الحقيقية). تعليمات البناء والتوقيع والتحضير للنشر على Google Play في
[`android/README.md`](android/README.md).

## تنبيه / Avertissement

هذه الأداة للحساب والتعليم فقط وليست نصيحة مالية. العملات الرقمية عالية المخاطر، والتعامل بها في المغرب ما يزال مقيداً منذ 2017 — تحقق من الوضع القانوني لدى الجهات الرسمية قبل أي خطوة عملية. سيناريوهات DCA وStaking افتراضية ولا تضمن أي عائد، وسعر التصفية تقدير تقريبي يختلف حسب المنصة.

Outil de calcul et d'apprentissage uniquement, pas un conseil financier. Les cryptomonnaies sont très risquées et restent restreintes au Maroc depuis 2017.

## الترخيص / Licence

[MIT](LICENSE) — Farok (yazid882)
