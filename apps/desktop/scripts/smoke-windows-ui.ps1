param([Parameter(Mandatory = $true)][int]$AppProcessId, [string]$Mode)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$owner = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ProcessIdProperty, $AppProcessId
)
$buttons = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Button
)

function Get-FrilDayButton {
    param([string]$Label, [bool]$Mini)
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    $name = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty, $Label
    )
    $match = [System.Windows.Automation.AndCondition]::new($buttons, $name)
    do {
        $windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $owner)
        foreach ($window in $windows) {
            if (($window.Current.Name -eq 'FrilDay 미니 타이머') -ne $Mini) { continue }
            $button = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $match)
            if ($null -ne $button -and $button.Current.IsEnabled) { return $button }
        }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    foreach ($window in $windows) {
        Write-Host "Window: $($window.Current.Name)"
        foreach ($button in $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $buttons)) {
            Write-Host "  Button: $($button.Current.Name)"
        }
    }
    throw "Could not find enabled button '$Label' in FrilDay"
}

function Invoke-FrilDayButton {
    param([string]$Label, [bool]$Mini)
    $element = Get-FrilDayButton $Label $Mini
    Write-Host "Invoking '$Label' (Mini Timer: $Mini)"
    $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}

if ($Mode -eq 'recovery') {
    Get-FrilDayButton 'Try again' $false | Out-Null
    exit 0
}

# The fixture uses Korean and a paused timer. Only touch the disposable app's
# own top-level windows, even when a runner hosts another interactive process.
Invoke-FrilDayButton '미니 타이머 열기' $false
Invoke-FrilDayButton '재개' $true
Invoke-FrilDayButton '일시정지' $false
Get-FrilDayButton '재개' $true | Out-Null
Invoke-FrilDayButton '마치기' $true
Write-Host 'Mini and main window actions completed'
