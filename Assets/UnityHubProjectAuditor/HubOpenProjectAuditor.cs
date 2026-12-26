// unity-hub-generated: HubOpenProjectAuditor v6
using System;
using System.Collections;
using System.IO;
using System.Reflection;
using UnityEditor;
using UnityEngine;

// Written by Unity Hub to open Project Auditor once. It deletes itself,
// its assembly definition and their folder.
[InitializeOnLoad]
static class HubOpenProjectAuditor
{
    const string k_ScriptPath = "Assets/UnityHubProjectAuditor/HubOpenProjectAuditor.cs";
    const string k_AsmdefPath = "Assets/UnityHubProjectAuditor/Unity.Hub.OpenProjectAuditor.asmdef";
    const string k_FolderPath = "Assets/UnityHubProjectAuditor";
    const string k_StatusPath = "Library/UnityHub/ProjectAuditorStatus.txt";
    const string k_WindowType = "Unity.ProjectAuditor.Editor.UI.ProjectAuditorWindow";
    const string k_ReportType = "Unity.ProjectAuditor.Editor.Report";
    const string k_AutosavePath = "Library/projectauditor-report-autosave.projectauditor";
    // The Upgrade workflow: the built-in module's page id, and on the package
    // the area filter and IssueCategory view that stand in for it.
    const string k_Page = "Upgrade";
    const string k_Area = "Upgrade";
    const string k_Category = "Code";
    const BindingFlags k_Flags = BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic;

    static HubOpenProjectAuditor()
    {
        EditorApplication.delayCall += Tick;
    }

    static void Tick()
    {
        if (EditorApplication.isCompiling || EditorApplication.isUpdating)
        {
            EditorApplication.delayCall += Tick;
            return;
        }

        string status;
        try
        {
            string note = OpenWindow();
            status = note == null ? "opened" : "opened\n" + note;
            if (note != null) Debug.LogWarning("[Unity Hub] Project Auditor opened, but not on the Upgrade page: " + note);
        }
        catch (Exception e)
        {
            status = "failed\n" + Unwrap(e).Message;
            Debug.LogWarning("[Unity Hub] Could not open Project Auditor: " + Unwrap(e).Message);
        }

        WriteStatus(status);
        Cleanup();
    }

    static Exception Unwrap(Exception e)
    {
        return e is TargetInvocationException && e.InnerException != null ? e.InnerException : e;
    }

    static Type FindType(string fullName)
    {
        foreach (Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
        {
            if (assembly.IsDynamic) continue;
            Type type = null;
            try { type = assembly.GetType(fullName, false); } catch { }
            if (type != null) return type;
        }
        return null;
    }

    // Opens the window and lands it on the Upgrade workflow. Throws when no
    // window opens; returns why it is not on the workflow, or null.
    static string OpenWindow()
    {
        Type windowType = FindType(k_WindowType);
        if (windowType == null) throw new Exception("Project Auditor is not installed in this project.");

        foreach (UnityEngine.Object existing in Resources.FindObjectsOfTypeAll(windowType))
        {
            DropEmptyReport(windowType, (EditorWindow)existing);
            ((EditorWindow)existing).Close();
        }
        DeleteEmptyAutosave();

        MethodInfo show = windowType.GetMethod("ShowWindow", k_Flags, null, Type.EmptyTypes, null);
        EditorWindow window = show != null ? show.Invoke(null, null) as EditorWindow : null;
        if (window == null)
        {
            window = (EditorWindow)ScriptableObject.CreateInstance(windowType);
            window.Show();
        }
        Center(window);

        string note;
        try
        {
            note = Navigate(windowType, window);
        }
        catch (Exception e)
        {
            note = Unwrap(e).Message;
        }
        DropEmptyReport(windowType, window);
        window.Focus();
        return note;
    }

    // The package window's serialized report is never null: Unity fills it
    // with an empty one. On every script reload the window autosaves it, then
    // loads it back and, finding no issues, shows "Loading report from file
    // was unsuccessful." Deleting this script causes one such reload, so drop
    // an empty report before it. A report with issues is left alone, and so
    // is the built-in module's window (6.4 on), which no package carries: its
    // report is its own, and nulling it could break that window's next OnGUI.
    static void DropEmptyReport(Type windowType, EditorWindow window)
    {
        try
        {
            if (UnityEditor.PackageManager.PackageInfo.FindForAssembly(windowType.Assembly) == null) return;
            FieldInfo reportField = windowType.GetField("m_Report", k_Flags);
            object report = reportField != null ? reportField.GetValue(window) : null;
            if (report != null && IssueCount(report) == 0) reportField.SetValue(window, null);
        }
        catch (Exception e)
        {
            Debug.LogWarning("[Unity Hub] Could not clear Project Auditor's empty report: " + Unwrap(e).Message);
        }
    }

    // An autosave left by an earlier reload holds the same empty report, and
    // a new window loads it as it opens.
    static void DeleteEmptyAutosave()
    {
        try
        {
            if (!File.Exists(k_AutosavePath)) return;
            Type reportType = FindType(k_ReportType);
            MethodInfo load = reportType != null ? reportType.GetMethod("Load", k_Flags, null, new[] { typeof(string) }, null) : null;
            if (load == null) return;
            object report = load.Invoke(null, new object[] { k_AutosavePath });
            if (report != null && IssueCount(report) == 0) File.Delete(k_AutosavePath);
        }
        catch (Exception e)
        {
            Debug.LogWarning("[Unity Hub] Could not check Project Auditor's autosaved report: " + Unwrap(e).Message);
        }
    }

    // The report's issue count, or -1 when it cannot be read.
    static int IssueCount(object report)
    {
        PropertyInfo count = report.GetType().GetProperty("NumTotalIssues", k_Flags);
        return count != null ? (int)count.GetValue(report, null) : -1;
    }

    // A new floating window opens wherever Unity last placed one, which can
    // be another display.
    static void Center(EditorWindow window)
    {
        if (window.docked) return;
        Rect main = EditorGUIUtility.GetMainWindowPosition();
        float width = Math.Min(Math.Max(window.position.width, 900f), main.width * 0.8f);
        float height = Math.Min(Math.Max(window.position.height, 600f), main.height * 0.8f);
        window.position = new Rect(main.x + (main.width - width) / 2, main.y + (main.height - height) / 2, width, height);
    }

    static string Navigate(Type windowType, EditorWindow window)
    {
        // The window builds its navigation tree lazily in OnGUI, and a view
        // change dereferences it, so paint before navigating.
        MethodInfo paint = typeof(EditorWindow).GetMethod("RepaintImmediately", k_Flags, null, Type.EmptyTypes, null);
        if (paint != null) paint.Invoke(window, null);

        FieldInfo pagesField = windowType.GetField("m_Pages", k_Flags);
        if (pagesField != null)
        {
            // 6.7 on: until a report exists the window draws only its Home
            // page, whose Upgrade tab carries the Start Analysis button.
            FieldInfo homeField = windowType.GetField("m_HomePage", k_Flags);
            object home = homeField != null ? homeField.GetValue(window) : null;
            FieldInfo tabField = home != null ? home.GetType().GetField("m_SelectedTab", k_Flags) : null;
            if (tabField == null || !Enum.IsDefined(tabField.FieldType, k_Page)) return "the Home page has no " + k_Page + " tab";
            tabField.SetValue(home, Enum.Parse(tabField.FieldType, k_Page));

            MethodInfo analyzed = windowType.GetMethod("IsAnalysisValid", k_Flags, null, Type.EmptyTypes, null);
            if (analyzed == null || !(bool)analyzed.Invoke(window, null)) return null;

            // A report is loaded: open the Upgrade page as a click on it does,
            // which also offers to analyze it when the report lacks it.
            object page = FindPage(pagesField.GetValue(window) as IEnumerable, k_Page);
            if (page == null) return "the window has no " + k_Page + " page";
            FieldInfo treeField = windowType.GetField("m_ViewSelectionTreeView", k_Flags);
            object tree = treeField != null ? treeField.GetValue(window) : null;
            MethodInfo select = tree != null ? tree.GetType().GetMethod("SelectPage", k_Flags, null, new[] { page.GetType(), typeof(bool) }, null) : null;
            if (select != null)
            {
                select.Invoke(tree, new[] { page, true });
                return null;
            }
            MethodInfo selected = windowType.GetMethod("OnSelectedPage", k_Flags, null, new[] { page.GetType() }, null);
            if (selected == null) return "the window cannot select a page";
            selected.Invoke(window, new[] { page });
            return null;
        }

        // The package from 3.2: a sidebar tree whose top-level items are the
        // window's tabs, Upgrade among them. Until a report exists the window
        // shows its Welcome view, and an analysis always lands on Summary, so
        // there is nothing to select before one.
        FieldInfo sidebarField = windowType.GetField("m_ViewSelectionTreeView", k_Flags);
        if (sidebarField != null && windowType.GetField("m_Tabs", k_Flags) != null)
        {
            MethodInfo valid = windowType.GetMethod("IsAnalysisValid", k_Flags, null, Type.EmptyTypes, null);
            if (valid == null || !(bool)valid.Invoke(window, null)) return null;

            object sidebar = sidebarField.GetValue(window);
            if (sidebar == null) return "the window has no sidebar";
            PropertyInfo rootProperty = sidebar.GetType().GetProperty("rootItem", k_Flags);
            object root = rootProperty != null ? rootProperty.GetValue(sidebar, null) : null;
            object item = FindChild(root, k_Page);
            if (item == null) return "the sidebar has no " + k_Page + " item";
            MethodInfo selectItem = null;
            foreach (MethodInfo method in sidebar.GetType().GetMethods(k_Flags))
            {
                if (method.Name == "SelectItem" && method.GetParameters().Length == 3) selectItem = method;
            }
            if (selectItem == null) return "the sidebar cannot select an item";
            // Select it as a click does: change the view and expand the item.
            selectItem.Invoke(sidebar, new[] { item, true, true });
            return null;
        }

        // 6.0 to 6.6 (the package, then the first built-in module): no pages,
        // and a welcome view with Start Analysis until a report exists. Set
        // its areas to Upgrade, and the view a report lands on to Code.
        Type selectionType = FindType("Unity.ProjectAuditor.Editor.UI.Framework.TreeViewSelection");
        MethodInfo setArea = windowType.GetMethod("SetAreaSelection", k_Flags);
        if (selectionType != null && setArea != null)
        {
            object selection = Activator.CreateInstance(selectionType);
            selectionType.GetMethod("Set", new[] { typeof(string) }).Invoke(selection, new object[] { k_Area });
            setArea.Invoke(window, new[] { selection });
        }
        FieldInfo viewManagerField = windowType.GetField("m_ViewManager", k_Flags);
        object viewManager = viewManagerField != null ? viewManagerField.GetValue(window) : null;
        Type categoryType = FindType("Unity.ProjectAuditor.Editor.IssueCategory");
        MethodInfo changeView = categoryType == null || viewManager == null
            ? null
            : viewManager.GetType().GetMethod("ChangeView", k_Flags, null, new[] { categoryType }, null);
        if (changeView == null || !Enum.IsDefined(categoryType, k_Category)) return "the window has no " + k_Category + " view";
        changeView.Invoke(viewManager, new[] { Enum.Parse(categoryType, k_Category) });
        return null;
    }

    // A top-level sidebar item named `name`.
    static object FindChild(object parent, string name)
    {
        PropertyInfo childrenProperty = parent != null ? parent.GetType().GetProperty("children", k_Flags) : null;
        IEnumerable children = childrenProperty != null ? childrenProperty.GetValue(parent, null) as IEnumerable : null;
        if (children == null) return null;
        foreach (object child in children)
        {
            PropertyInfo nameProperty = child != null ? child.GetType().GetProperty("displayName", k_Flags) : null;
            if (nameProperty != null && (nameProperty.GetValue(child, null) as string) == name) return child;
        }
        return null;
    }

    // A page whose id is `id`, searched through the pages and their children.
    static object FindPage(IEnumerable pages, string id)
    {
        if (pages == null) return null;
        foreach (object page in pages)
        {
            if (page == null) continue;
            Type type = page.GetType();
            FieldInfo idField = type.GetField("id", k_Flags);
            object pageId = idField != null ? idField.GetValue(page) : null;
            if (pageId != null && pageId.ToString() == id) return page;
            FieldInfo childrenField = type.GetField("children", k_Flags);
            object found = FindPage(childrenField != null ? childrenField.GetValue(page) as IEnumerable : null, id);
            if (found != null) return found;
        }
        return null;
    }

    static void WriteStatus(string status)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(k_StatusPath));
            File.WriteAllText(k_StatusPath, status);
        }
        catch (Exception e)
        {
            Debug.LogWarning("[Unity Hub] Could not report the Project Auditor status: " + e.Message);
        }
    }

    static void Cleanup()
    {
        AssetDatabase.DeleteAsset(k_ScriptPath);
        AssetDatabase.DeleteAsset(k_AsmdefPath);
        string folder = Path.GetFullPath(k_FolderPath);
        if (!Directory.Exists(folder)) return;
        if (Directory.GetDirectories(folder).Length > 0) return;
        foreach (string file in Directory.GetFiles(folder))
        {
            if (!file.EndsWith(".DS_Store")) return;
        }
        AssetDatabase.DeleteAsset(k_FolderPath);
    }
}
