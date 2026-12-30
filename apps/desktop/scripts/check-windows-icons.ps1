# Inspect the shell icon of both executables. An embedded copy of the app ICO
# inside the compressed installer payload does not prove the setup icon is set.
param([Parameter(Mandatory)][string[]]$Paths)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
foreach ($file in $Paths) {
    $icon = [System.Drawing.Icon]::ExtractAssociatedIcon((Resolve-Path $file).Path)
    $image = $icon.ToBitmap()
    try {
        $blue = 0
        $yellow = 0
        for ($y = 0; $y -lt $image.Height; $y++) {
            for ($x = 0; $x -lt $image.Width; $x++) {
                $p = $image.GetPixel($x, $y)
                if ($p.A -lt 100) { continue }
                if ($p.B -gt 120 -and $p.G -gt 60 -and $p.R -lt 60) { $blue++ }
                if ($p.R -gt 150 -and $p.G -gt 120 -and $p.B -lt 100) { $yellow++ }
            }
        }
        if ($blue -lt 4 -or $yellow -lt 4) { throw "Missing FrilDay icon on $file" }
    } finally {
        $image.Dispose()
        $icon.Dispose()
    }
}
