$ErrorActionPreference = 'Stop'
$proj = 'C:\Users\User\.gemini\antigravity\scratch\nexsynchr-android'
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
$bt = "$sdk\build-tools\35.0.0"
$androidJar = "$sdk\platforms\android-35\android.jar"
$jdkHome = 'C:\Program Files\Microsoft\jdk-17.0.21.103-hotspot'
$jdk = "$jdkHome\bin"
$env:JAVA_HOME = $jdkHome
$env:Path = "$jdk;$env:Path"

$build = "$proj\build"
$compiledRes = "$build\compiled_res"
$gen = "$build\gen"
$classes = "$build\classes"
$dex = "$build\dex"

Remove-Item -Path $build -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $compiledRes, $gen, $classes, $dex -Force | Out-Null

# 1. Compile resources
& "$bt\aapt2.exe" compile --dir "$proj\res" -o "$compiledRes\res.zip"
if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile failed' }

# 2. Link resources & generate R.java + unaligned APK
& "$bt\aapt2.exe" link `
  -o "$build\unsigned.apk" `
  -I $androidJar `
  --manifest "$proj\AndroidManifest.xml" `
  --java $gen `
  -R "$compiledRes\res.zip" `
  --auto-add-overlay
if ($LASTEXITCODE -ne 0) { throw 'aapt2 link failed' }

# 3. Compile Java sources
$javaFiles = @(
  "$proj\src\site\nexsync\hr\MainActivity.java",
  "$proj\src\site\nexsync\hr\NotificationJobService.java",
  "$gen\site\nexsync\hr\R.java"
)
& "$jdk\javac.exe" --release 11 -classpath $androidJar -d $classes $javaFiles
if ($LASTEXITCODE -ne 0) { throw 'javac failed' }

# 4. Convert .class files to classes.dex
$classFiles = Get-ChildItem -Path $classes -Recurse -Filter *.class | ForEach-Object { $_.FullName }
& "$bt\d8.bat" --lib $androidJar --min-api 24 --output $dex $classFiles
if ($LASTEXITCODE -ne 0) { throw 'd8 failed' }

# 5. Add classes.dex to the APK
Push-Location $dex
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open("$build\unsigned.apk", 'Update')
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$dex\classes.dex", 'classes.dex') | Out-Null
$zip.Dispose()
Pop-Location

# 6. Align APK
& "$bt\zipalign.exe" -f -p 4 "$build\unsigned.apk" "$build\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw 'zipalign failed' }

# 7. Create debug keystore if missing & sign APK
$keystore = "$proj\debug.keystore"
if (-not (Test-Path $keystore)) {
  & "$jdk\keytool.exe" -genkey -v `
    -keystore $keystore `
    -storepass android `
    -alias androiddebugkey `
    -keypass android `
    -keyalg RSA `
    -keysize 2048 `
    -validity 10000 `
    -dname "CN=NexSyncHR,O=NexSync,C=PH"
  if ($LASTEXITCODE -ne 0) { throw 'keytool failed' }
}

$finalApk = "$proj\NexSyncHR.apk"
& "$bt\apksigner.bat" sign `
  --ks $keystore `
  --ks-pass pass:android `
  --ks-key-alias androiddebugkey `
  --key-pass pass:android `
  --out $finalApk `
  "$build\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw 'apksigner failed' }

& "$bt\apksigner.bat" verify --verbose $finalApk
if ($LASTEXITCODE -ne 0) { throw 'apksigner verify failed' }

Get-Item $finalApk | Select-Object FullName, Length
